//! Stonk Charity v2: a StonkFun launch, paired with ANY quote token, whose creator fees go to a
//! charity, for good.
//!
//! How the money moves
//! -------------------
//! A launch is an ordinary StonkFun STANDARD LaunchLab pool whose `creator` is this program's VAULT
//! address for the mint, `["vault", mint]` (LaunchLab's creator does not sign). StonkFun forwards the
//! creator's share of every trade to the creator, before and after graduation (verified on mainnet
//! 8 Dec 2026, also for off-curve creators):
//!   * on a SOL pair as plain native SOL to the vault;
//!   * on any other pair as the QUOTE TOKEN into the vault's associated token account (the
//!     forwarder creates it), proven on STONK and STRK pairs.
//! Every amount in Terms is in the launch's quote units (lamports on SOL).
//!
//! SOL / tokens leave the vault only through:
//!   * `donate`: the charity's booked share to donate.gg's relay for the terms' config id, credited
//!     to the vault; source = native SOL (wrapped), the quote token itself, or SOL converted from it.
//!     The vault's lamports must be untouched and its source account must fall by exactly the amount;
//!   * `convert` (keeper): the charity's booked share of a quote token donate.gg refuses (stock-type
//!     tokens) sold for SOL through Jupiter into the vault's OWN WSOL account. ⚠ The route and its
//!     floor are the keeper's (documented trust, bounded to the charity's booked quote balance);
//!   * `pay_wallet` / `pay_wallet_token`: a wallet leg's owed amount, to that wallet only;
//!   * `claim_account` / `claim_account_token`: an X or GitHub leg's owed amount, to the wallet our
//!     claims signer names after the account holder signed in;
//!   * `burn` (keeper): a burn leg's owed amount buys the launch token on ITS OWN pool (pool PDA,
//!     instruction and the vault's own accounts pinned, floor computed on chain from pre-swap
//!     reserves, ≤ 1% of the pool's quote side) and every token the vault holds is burned.
//! `split` (permissionless) only books new money to the charity and the legs.
//!
//! ⛔ No withdraw, rescue or owner path. The admin rotates the keeper and claims signer only.
//! ⛔ Terms are written ONCE, by the MINT keypair, while the mint does not exist yet.
//! 🔴 Review 8 Dec (v1): burn checked only the swap program → keeper could use its own pool. Fixed.

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::invoke_signed,
};
use anchor_lang::system_program;
use anchor_spl::associated_token::{self, get_associated_token_address_with_program_id, AssociatedToken};
use anchor_spl::token::{self, Token};
use anchor_spl::token_interface::{self, Mint as IMint, TokenAccount as ITokenAccount, TokenInterface};

declare_id!("3zqVpo17RKhMYV5y1g5TncTKxoQHJBApNrjMa5ofB2qh");

pub mod ids {
    use anchor_lang::prelude::*;
    pub const RELAY: Pubkey = pubkey!("RLAYHr9TRFcKB2ubYQhspcnXiaGpaVzNQvHytt47RZu");
    pub const LAUNCHLAB: Pubkey = pubkey!("LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj");
    pub const CPMM: Pubkey = pubkey!("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
    pub const CPMM_STONKFUN_CONFIG: Pubkey = pubkey!("CRRS5ieQmBrZjWhcj99JuGrT5tyuWDaGAXLXLFjbAtjQ");
    /// StonkFun's forwarder: it creates every graduated CPMM pool of its launches (14/14 on SOL,
    /// STONK, USDC and SPYX pairs, read 8 Dec 2026). Review v2 finding 1: the pool PDA alone is not
    /// enough, because anyone may create the "canonical" pool before graduation.
    pub const STONKFUN_POOL_CREATOR: Pubkey = pubkey!("5CEbueQnq1Ym2uSSx2xXds3jQAqT1BDnkA59RZobSPAG");
    /// Jupiter aggregator v6: the only program `convert` may route through.
    pub const JUPITER: Pubkey = pubkey!("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
    pub const WSOL: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
    pub const TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    pub const TOKEN_2022: Pubkey = pubkey!("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
}

pub const BPS: u64 = 10_000;
pub const MAX_LEGS: usize = 5;
pub const MIN_SPLIT: u64 = 1_000;
pub const BURN_MAX_SHARE: u64 = 100;
pub const BURN_MIN_OUT_BPS: u64 = 9_500;
const RELAY_DONATE_WITH_PAYER: [u8; 8] = [120, 217, 57, 241, 135, 104, 139, 184];
const LL_BUY_EXACT_IN: [u8; 8] = [0xfa, 0xea, 0x0d, 0x7b, 0xd5, 0x9c, 0x13, 0xec];
const CPMM_SWAP_BASE_IN: [u8; 8] = [0x8f, 0xbe, 0x5a, 0xda, 0xc4, 0x1e, 0x33, 0xde];

pub const LEG_WALLET: u8 = 1;
pub const LEG_X: u8 = 2;
pub const LEG_GITHUB: u8 = 3;
pub const LEG_BURN: u8 = 4;

/// donate sources
pub const SRC_NATIVE: u8 = 0;
pub const SRC_QUOTE: u8 = 1;
pub const SRC_CONVERTED: u8 = 2;

#[program]
pub mod stonk_charity {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, admin: Pubkey, keeper: Pubkey, claims_signer: Pubkey, min_charity_bps: u16) -> Result<()> {
        require!(min_charity_bps as u64 <= BPS && min_charity_bps >= 1, CharityError::BadBps);
        let c = &mut ctx.accounts.config;
        c.admin = admin;
        c.keeper = keeper;
        c.claims_signer = claims_signer;
        c.min_charity_bps = min_charity_bps;
        c.bump = ctx.bumps.config;
        Ok(())
    }

    pub fn set_roles(ctx: Context<AdminOnly>, keeper: Pubkey, claims_signer: Pubkey) -> Result<()> {
        let c = &mut ctx.accounts.config;
        c.keeper = keeper;
        c.claims_signer = claims_signer;
        emit!(RolesSet { keeper, claims_signer });
        Ok(())
    }

    pub fn set_admin(ctx: Context<AdminOnly>, admin: Pubkey) -> Result<()> {
        require_keys_neq!(admin, Pubkey::default(), CharityError::BadLeg);
        ctx.accounts.config.admin = admin;
        Ok(())
    }

    /// Writes a launch's terms for ever (charity, split, QUOTE TOKEN) and prepays the vault's floor.
    pub fn register(ctx: Context<Register>, config_id: Pubkey, charity_bps: u16, legs: Vec<LegArg>) -> Result<()> {
        let cfg = &ctx.accounts.config;
        let mint = &ctx.accounts.mint;
        require!(mint.lamports() == 0 && mint.data_is_empty(), CharityError::MintExists);
        require_keys_neq!(config_id, Pubkey::default(), CharityError::BadCharity);
        require!(charity_bps >= cfg.min_charity_bps && charity_bps as u64 <= BPS, CharityError::CharityShareTooLow);
        require!(legs.len() <= MAX_LEGS, CharityError::TooManyLegs);
        // the quote: a real mint under the classic or 2022 token program
        let q = &ctx.accounts.quote_mint;
        let qp = *q.owner;
        // a MINT, not a token account: classic mints are exactly 82 bytes; a Token-2022 mint with
        // extensions is longer and carries AccountType::Mint (1) at byte 165 (review v2, low).
        let is_mint = {
            let d = q.try_borrow_data()?;
            d.len() == 82 || (qp == ids::TOKEN_2022 && d.len() > 165 && d[165] == 1)
        };
        require!((qp == ids::TOKEN || qp == ids::TOKEN_2022) && is_mint, CharityError::BadQuote);
        require_keys_neq!(q.key(), mint.key(), CharityError::BadQuote);

        let rest = BPS - charity_bps as u64;
        let mut sum: u64 = 0;
        let mut burns = 0;
        let mut stored = [Leg::default(); MAX_LEGS];
        for (i, l) in legs.iter().enumerate() {
            require!(l.bps > 0, CharityError::BadLeg);
            sum += l.bps as u64;
            match l.kind {
                LEG_WALLET => {
                    require_keys_neq!(l.wallet, Pubkey::default(), CharityError::BadLeg);
                    require!(l.id == 0, CharityError::BadLeg);
                }
                LEG_X | LEG_GITHUB => require!(l.id > 0 && l.wallet == Pubkey::default(), CharityError::BadLeg),
                LEG_BURN => {
                    require!(l.id == 0 && l.wallet == Pubkey::default(), CharityError::BadLeg);
                    burns += 1;
                }
                _ => return err!(CharityError::BadLeg),
            }
            for p in legs.iter().take(i) {
                require!(!(p.kind == l.kind && p.wallet == l.wallet && p.id == l.id), CharityError::DuplicateLeg);
            }
            stored[i] = Leg { kind: l.kind, bps: l.bps, wallet: l.wallet, id: l.id };
        }
        require!(burns <= 1, CharityError::DuplicateLeg);
        require!(sum == rest, CharityError::SplitMustAddUp);

        let floor = Rent::get()?.minimum_balance(0);
        let t = &mut ctx.accounts.terms;
        t.mint = mint.key();
        t.creator = ctx.accounts.payer.key();
        t.config_id = config_id;
        t.quote_mint = q.key();
        t.quote_program = qp;
        t.charity_bps = charity_bps;
        t.n_legs = legs.len() as u8;
        t.legs = stored;
        t.owed = [0; MAX_LEGS];
        t.paid = [0; MAX_LEGS];
        t.donated = 0;
        t.charity_owed = 0;
        t.charity_sol_owed = 0;
        t.donated_sol = 0;
        t.floor = floor;
        t.registered_at = Clock::get()?.unix_timestamp;
        t.vault_bump = ctx.bumps.vault;
        t.bump = ctx.bumps.terms;

        let have = ctx.accounts.vault.lamports();
        if have < floor {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer { from: ctx.accounts.payer.to_account_info(), to: ctx.accounts.vault.to_account_info() },
                ),
                floor - have,
            )?;
        }
        emit!(Registered { mint: t.mint, creator: t.creator, config_id, charity_bps, vault: ctx.accounts.vault.key(), quote_mint: t.quote_mint });
        Ok(())
    }

    /// Permissionless. BOOKS new money (quote units) to the charity and the legs. Moves nothing.
    /// `vault_quote`: the vault's quote ATA (token pairs); ignored on SOL pairs.
    pub fn split(ctx: Context<Split>) -> Result<()> {
        let t = &ctx.accounts.terms;
        let bal = vault_balance(t, &ctx.accounts.vault, &ctx.accounts.vault_quote.to_account_info())?;
        let floor = if is_native(t) { effective_floor(t)? } else { 0 };
        let held = held_total(t);
        let avail = bal.saturating_sub(floor).saturating_sub(held);
        require!(avail >= MIN_SPLIT, CharityError::NothingToDistribute);
        let t = &mut ctx.accounts.terms;
        let mut legs_total = 0u64;
        for i in 0..t.n_legs as usize {
            let s = (avail as u128 * t.legs[i].bps as u128 / BPS as u128) as u64;
            t.owed[i] += s;
            legs_total += s;
        }
        let charity = avail - legs_total;
        t.charity_owed += charity;
        emit!(Booked { mint: t.mint, to_charity: charity, to_legs: legs_total });
        Ok(())
    }

    /// Permissionless. Donates the charity's booked share through donate.gg, credited to the vault.
    ///   source 0: SOL pair, the native SOL booked (wrapped here);
    ///   source 1: token pair, the quote token itself (donate.gg must accept that mint);
    ///   source 2: token pair, the SOL `convert` produced.
    pub fn donate<'info>(ctx: Context<'_, '_, '_, 'info, Donate<'info>>, source: u8) -> Result<()> {
        let t = &ctx.accounts.terms;
        let native = is_native(t);
        let (amount, mint_key, prog_key) = match source {
            SRC_NATIVE => {
                require!(native, CharityError::WrongSource);
                (t.charity_owed, ids::WSOL, ids::TOKEN)
            }
            SRC_QUOTE => {
                require!(!native, CharityError::WrongSource);
                (t.charity_owed, t.quote_mint, t.quote_program)
            }
            SRC_CONVERTED => {
                require!(!native, CharityError::WrongSource);
                (t.charity_sol_owed, ids::WSOL, ids::TOKEN)
            }
            _ => return err!(CharityError::WrongSource),
        };
        require!(amount > 0, CharityError::NothingOwed);
        let a = &ctx.accounts;
        require_keys_eq!(a.donate_mint.key(), mint_key, CharityError::BadAccount);
        require_keys_eq!(a.source_token_program.key(), prog_key, CharityError::BadAccount);
        require_keys_eq!(a.vault_source.key(), get_associated_token_address_with_program_id(&a.vault.key(), &mint_key, &prog_key), CharityError::BadAccount);
        let mint = t.mint;
        let config_id = t.config_id;
        let seeds: &[&[u8]] = &[b"vault", mint.as_ref(), &[t.vault_bump]];
        // ⛔ Review v2 finding 2: the vault must still cover EVERYTHING it owes (legs included), or
        // a shortfall (an issuer clawing a stock token back) would be paid out of the legs' share.
        match source {
            SRC_NATIVE => require!(a.vault.lamports() >= effective_floor(t)? + held_total(t), CharityError::VaultShort),
            SRC_QUOTE => require!(token_amount(&a.vault_source.to_account_info())? >= held_total(t), CharityError::VaultShort),
            _ => {}
        }

        if source == SRC_NATIVE {
            associated_token::create_idempotent(CpiContext::new(
                a.associated_token_program.to_account_info(),
                associated_token::Create {
                    payer: a.payer.to_account_info(),
                    associated_token: a.vault_source.to_account_info(),
                    authority: a.vault.to_account_info(),
                    mint: a.donate_mint.to_account_info(),
                    system_program: a.system_program.to_account_info(),
                    token_program: a.source_token_program.to_account_info(),
                },
            ))?;
            system_program::transfer(
                CpiContext::new_with_signer(
                    a.system_program.to_account_info(),
                    system_program::Transfer { from: a.vault.to_account_info(), to: a.vault_source.to_account_info() },
                    &[seeds],
                ),
                amount,
            )?;
            token::sync_native(CpiContext::new(a.source_token_program.to_account_info(), token::SyncNative { account: a.vault_source.to_account_info() }))?;
        }
        let pre_vault = a.vault.lamports();
        let pre_src = token_amount(&a.vault_source.to_account_info())?;
        require!(pre_src >= amount, CharityError::VaultShort);

        let message = format!("stonkcharity:{}", mint);
        let mut data = Vec::with_capacity(8 + 8 + 32 + 2 + 4 + message.len() + 32);
        data.extend_from_slice(&RELAY_DONATE_WITH_PAYER);
        data.extend_from_slice(&amount.to_le_bytes());
        data.extend_from_slice(config_id.as_ref());
        data.extend_from_slice(&0u16.to_le_bytes());
        data.extend_from_slice(&(message.len() as u32).to_le_bytes());
        data.extend_from_slice(message.as_bytes());
        data.extend_from_slice(a.vault.key().as_ref());
        let ix = Instruction {
            program_id: ids::RELAY,
            accounts: vec![
                AccountMeta::new(a.epoch_tracker.key(), false),
                AccountMeta::new(a.debouncer.key(), false),
                AccountMeta::new(a.debouncer_token_account.key(), false),
                AccountMeta::new(a.donate_mint.key(), false),
                AccountMeta::new(a.vault_source.key(), false),
                AccountMeta::new(a.vault.key(), true),
                AccountMeta::new(a.payer.key(), true),
                AccountMeta::new_readonly(a.mint_whitelist.key(), false),
                AccountMeta::new_readonly(a.associated_token_program.key(), false),
                AccountMeta::new_readonly(a.source_token_program.key(), false),
                AccountMeta::new_readonly(a.system_program.key(), false),
                AccountMeta::new_readonly(a.relay_event_authority.key(), false),
                AccountMeta::new_readonly(a.relay_program.key(), false),
            ],
            data,
        };
        invoke_signed(
            &ix,
            &[
                a.epoch_tracker.to_account_info(),
                a.debouncer.to_account_info(),
                a.debouncer_token_account.to_account_info(),
                a.donate_mint.to_account_info(),
                a.vault_source.to_account_info(),
                a.vault.to_account_info(),
                a.payer.to_account_info(),
                a.mint_whitelist.to_account_info(),
                a.associated_token_program.to_account_info(),
                a.source_token_program.to_account_info(),
                a.system_program.to_account_info(),
                a.relay_event_authority.to_account_info(),
                a.relay_program.to_account_info(),
            ],
            &[seeds],
        )?;
        // ⛔ exactly the charity's share left the source account, nothing else of the vault's
        require!(ctx.accounts.vault.lamports() == pre_vault, CharityError::RelayTookTooMuch);
        let post_src = token_amount(&ctx.accounts.vault_source.to_account_info())?;
        require!(pre_src.checked_sub(post_src) == Some(amount), CharityError::RelayTookTooMuch);

        let t = &mut ctx.accounts.terms;
        if source == SRC_CONVERTED {
            t.charity_sol_owed = 0;
            t.donated_sol += amount;
        } else {
            t.charity_owed = 0;
            t.donated += amount;
        }
        emit!(Donated { mint: t.mint, config_id: t.config_id, asset: mint_key, amount, total_donated: if source == SRC_CONVERTED { t.donated_sol } else { t.donated } });
        Ok(())
    }

    /// Keeper only, token pairs only: sell up to the charity's booked quote balance for SOL through
    /// Jupiter, into the vault's own WSOL account (for quotes donate.gg refuses, e.g. stock tokens).
    /// Checks: Jupiter only; the vault's quote account falls by at most `amount_in`; its WSOL account
    /// rises by at least `min_out`; the vault's lamports are untouched. ⚠ The route and `min_out` are
    /// the keeper's: a trusted hop bounded to the charity's booked quote balance.
    pub fn convert<'info>(ctx: Context<'_, '_, 'info, 'info, Convert<'info>>, amount_in: u64, min_out: u64, swap_data: Vec<u8>) -> Result<()> {
        let t = &ctx.accounts.terms;
        require!(!is_native(t), CharityError::WrongSource);
        require!(amount_in > 0 && amount_in <= t.charity_owed, CharityError::NothingOwed);
        require!(min_out > 0, CharityError::SlippageExceeded);
        require_keys_eq!(ctx.accounts.swap_program.key(), ids::JUPITER, CharityError::WrongSwapProgram);
        require_keys_eq!(ctx.accounts.quote_mint.key(), t.quote_mint, CharityError::BadAccount);
        require_keys_eq!(ctx.accounts.vault_quote.key(), get_associated_token_address_with_program_id(&ctx.accounts.vault.key(), &t.quote_mint, &t.quote_program), CharityError::BadAccount);
        let mint = t.mint;
        let seeds: &[&[u8]] = &[b"vault", mint.as_ref(), &[t.vault_bump]];
        let vault_key = ctx.accounts.vault.key();

        let pre_q = token_amount(&ctx.accounts.vault_quote.to_account_info())?;
        require!(pre_q >= held_total(t), CharityError::VaultShort); // review v2 finding 2
        let pre_w = ctx.accounts.vault_wsol.amount;
        let pre_l = ctx.accounts.vault.lamports();
        let rem = ctx.remaining_accounts;
        let metas: Vec<AccountMeta> = rem.iter().map(|a| AccountMeta { pubkey: a.key(), is_signer: a.key() == vault_key || a.is_signer, is_writable: a.is_writable }).collect();
        let mut infos: Vec<AccountInfo<'info>> = rem.to_vec();
        infos.push(ctx.accounts.vault.to_account_info());
        infos.push(ctx.accounts.swap_program.to_account_info());
        invoke_signed(&Instruction { program_id: ids::JUPITER, accounts: metas, data: swap_data }, &infos, &[seeds])?;

        ctx.accounts.vault_wsol.reload()?;
        require!(ctx.accounts.vault.lamports() >= pre_l, CharityError::SwapTookTooMuch);
        let post_q = token_amount(&ctx.accounts.vault_quote.to_account_info())?;
        let spent = pre_q.checked_sub(post_q).ok_or(CharityError::SwapTookTooMuch)?;
        require!(spent > 0 && spent <= amount_in, CharityError::SwapTookTooMuch);
        let got = ctx.accounts.vault_wsol.amount.checked_sub(pre_w).ok_or(CharityError::SlippageExceeded)?;
        require!(got >= min_out, CharityError::SlippageExceeded);

        let t = &mut ctx.accounts.terms;
        t.charity_owed -= spent;
        t.charity_sol_owed += got;
        emit!(Converted { mint: t.mint, spent, got });
        Ok(())
    }

    /// Permissionless, SOL pairs: a wallet leg's owed SOL to that wallet.
    pub fn pay_wallet(ctx: Context<PayWallet>, leg: u8) -> Result<()> {
        let i = leg as usize;
        let t = &ctx.accounts.terms;
        require!(is_native(t), CharityError::WrongSource);
        require!(i < t.n_legs as usize && t.legs[i].kind == LEG_WALLET, CharityError::BadLeg);
        require_keys_eq!(ctx.accounts.recipient.key(), t.legs[i].wallet, CharityError::WrongRecipient);
        let amount = t.owed[i];
        require!(amount > 0, CharityError::NothingOwed);
        pay_out_native(&ctx.accounts.vault, &ctx.accounts.recipient.to_account_info(), &ctx.accounts.system_program, t, amount)?;
        let t = &mut ctx.accounts.terms;
        t.owed[i] = 0;
        t.paid[i] += amount;
        emit!(LegPaid { mint: t.mint, leg, kind: LEG_WALLET, to: ctx.accounts.recipient.key(), amount });
        Ok(())
    }

    /// Permissionless, token pairs: a wallet leg's owed quote tokens to that wallet's token account.
    pub fn pay_wallet_token(ctx: Context<PayWalletToken>, leg: u8) -> Result<()> {
        let i = leg as usize;
        let t = &ctx.accounts.terms;
        require!(!is_native(t), CharityError::WrongSource);
        require!(i < t.n_legs as usize && t.legs[i].kind == LEG_WALLET, CharityError::BadLeg);
        require_keys_eq!(ctx.accounts.recipient_token.owner, t.legs[i].wallet, CharityError::WrongRecipient);
        let amount = t.owed[i];
        require!(amount > 0, CharityError::NothingOwed);
        pay_out_token(&ctx.accounts.vault, &ctx.accounts.vault_quote, &ctx.accounts.quote_mint, &ctx.accounts.recipient_token, &ctx.accounts.quote_program, t, amount)?;
        let t = &mut ctx.accounts.terms;
        t.owed[i] = 0;
        t.paid[i] += amount;
        emit!(LegPaid { mint: t.mint, leg, kind: LEG_WALLET, to: t.legs[i].wallet, amount });
        Ok(())
    }

    /// An X/GitHub leg's owed SOL, SOL pairs, to the wallet the claims signer names.
    pub fn claim_account(ctx: Context<ClaimAccount>, leg: u8) -> Result<()> {
        let i = leg as usize;
        let t = &ctx.accounts.terms;
        require!(is_native(t), CharityError::WrongSource);
        require!(i < t.n_legs as usize && (t.legs[i].kind == LEG_X || t.legs[i].kind == LEG_GITHUB), CharityError::BadLeg);
        let amount = t.owed[i];
        require!(amount > 0, CharityError::NothingOwed);
        pay_out_native(&ctx.accounts.vault, &ctx.accounts.recipient.to_account_info(), &ctx.accounts.system_program, t, amount)?;
        let t = &mut ctx.accounts.terms;
        let kind = t.legs[i].kind;
        t.owed[i] = 0;
        t.paid[i] += amount;
        emit!(LegPaid { mint: t.mint, leg, kind, to: ctx.accounts.recipient.key(), amount });
        Ok(())
    }

    /// An X/GitHub leg's owed quote tokens, token pairs, to the token account the claims signer names.
    pub fn claim_account_token(ctx: Context<ClaimAccountToken>, leg: u8) -> Result<()> {
        let i = leg as usize;
        let t = &ctx.accounts.terms;
        require!(!is_native(t), CharityError::WrongSource);
        require!(i < t.n_legs as usize && (t.legs[i].kind == LEG_X || t.legs[i].kind == LEG_GITHUB), CharityError::BadLeg);
        let amount = t.owed[i];
        require!(amount > 0, CharityError::NothingOwed);
        pay_out_token(&ctx.accounts.vault, &ctx.accounts.vault_quote, &ctx.accounts.quote_mint, &ctx.accounts.recipient_token, &ctx.accounts.quote_program, t, amount)?;
        let t = &mut ctx.accounts.terms;
        let kind = t.legs[i].kind;
        t.owed[i] = 0;
        t.paid[i] += amount;
        emit!(LegPaid { mint: t.mint, leg, kind, to: ctx.accounts.recipient_token.owner, amount });
        Ok(())
    }

    /// Keeper only: a burn leg's owed quote buys the launch token on its OWN pool, then every token
    /// the vault holds is burned. Pool PDA, instruction, accounts, floor and size are checked here.
    pub fn burn<'info>(ctx: Context<'_, '_, 'info, 'info, Burn<'info>>, leg: u8, amount_in: u64, swap_data: Vec<u8>) -> Result<()> {
        let i = leg as usize;
        let t = &ctx.accounts.terms;
        require!(i < t.n_legs as usize && t.legs[i].kind == LEG_BURN, CharityError::BadLeg);
        require!(amount_in > 0 && amount_in <= t.owed[i], CharityError::NothingOwed);
        let native = is_native(t);
        let quote = t.quote_mint;
        let qprog = if native { ids::TOKEN } else { t.quote_program };
        require_keys_eq!(ctx.accounts.quote_mint.key(), quote, CharityError::BadAccount);
        require_keys_eq!(ctx.accounts.quote_program.key(), qprog, CharityError::BadAccount);
        let vault_key = ctx.accounts.vault.key();
        require_keys_eq!(ctx.accounts.vault_quote.key(), get_associated_token_address_with_program_id(&vault_key, &quote, &qprog), CharityError::BadAccount);
        let swap_program = ctx.accounts.swap_program.key();
        let mint_key = t.mint;
        let rem = ctx.remaining_accounts;
        require!(swap_data.len() >= 24, CharityError::WrongSwap);
        let data_amount = u64::from_le_bytes(swap_data[8..16].try_into().unwrap());
        require!(data_amount == amount_in, CharityError::WrongSwap);
        let vq = ctx.accounts.vault_quote.key();
        let vt = ctx.accounts.vault_token.key();

        let (quote_reserve, token_reserve) = if swap_program == ids::LAUNCHLAB {
            require!(swap_data[0..8] == LL_BUY_EXACT_IN, CharityError::WrongSwap);
            require!(rem.len() >= 18, CharityError::WrongSwap);
            let pool = Pubkey::find_program_address(&[b"pool", mint_key.as_ref(), quote.as_ref()], &ids::LAUNCHLAB).0;
            require_keys_eq!(rem[0].key(), vault_key, CharityError::WrongSwap);
            require_keys_eq!(rem[4].key(), pool, CharityError::WrongPool);
            require_keys_eq!(rem[5].key(), vt, CharityError::WrongSwap);
            require_keys_eq!(rem[6].key(), vq, CharityError::WrongSwap);
            require_keys_eq!(rem[9].key(), mint_key, CharityError::WrongSwap);
            require_keys_eq!(rem[10].key(), quote, CharityError::WrongSwap);
            require_keys_eq!(*rem[4].owner, ids::LAUNCHLAB, CharityError::WrongPool);
            let d = rem[4].try_borrow_data()?;
            require!(d.len() >= 269, CharityError::WrongPool);
            require!(d[17] == 0, CharityError::WrongPool);
            require!(d[205..237] == mint_key.to_bytes() && d[237..269] == quote.to_bytes(), CharityError::WrongPool);
            (rd64(&d, 45).checked_add(rd64(&d, 61)).ok_or(CharityError::WrongPool)?, rd64(&d, 37).checked_sub(rd64(&d, 53)).ok_or(CharityError::WrongPool)?)
        } else if swap_program == ids::CPMM {
            require!(swap_data[0..8] == CPMM_SWAP_BASE_IN, CharityError::WrongSwap);
            require!(rem.len() >= 13, CharityError::WrongSwap);
            let quote_first = quote.to_bytes() < mint_key.to_bytes();
            let (m0, m1) = if quote_first { (quote, mint_key) } else { (mint_key, quote) };
            let pool = Pubkey::find_program_address(&[b"pool", ids::CPMM_STONKFUN_CONFIG.as_ref(), m0.as_ref(), m1.as_ref()], &ids::CPMM).0;
            require_keys_eq!(rem[0].key(), vault_key, CharityError::WrongSwap);
            require_keys_eq!(rem[2].key(), ids::CPMM_STONKFUN_CONFIG, CharityError::WrongPool);
            require_keys_eq!(rem[3].key(), pool, CharityError::WrongPool);
            require_keys_eq!(rem[4].key(), vq, CharityError::WrongSwap);
            require_keys_eq!(rem[5].key(), vt, CharityError::WrongSwap);
            require_keys_eq!(rem[10].key(), quote, CharityError::WrongSwap);
            require_keys_eq!(rem[11].key(), mint_key, CharityError::WrongSwap);
            require_keys_eq!(*rem[3].owner, ids::CPMM, CharityError::WrongPool);
            let d = rem[3].try_borrow_data()?;
            require!(d.len() >= 413, CharityError::WrongPool);
            require!(d[40..72] == ids::STONKFUN_POOL_CREATOR.to_bytes(), CharityError::WrongPool);
            let v0 = Pubkey::new_from_array(d[72..104].try_into().unwrap());
            let v1 = Pubkey::new_from_array(d[104..136].try_into().unwrap());
            let (qv, tv, qi, ti) = if quote_first { (v0, v1, 0usize, 1usize) } else { (v1, v0, 1, 0) };
            require_keys_eq!(rem[6].key(), qv, CharityError::WrongPool);
            require_keys_eq!(rem[7].key(), tv, CharityError::WrongPool);
            let parked = |side: usize| -> u64 {
                let (p, f, c) = if side == 0 { (341, 357, 397) } else { (349, 365, 405) };
                rd64(&d, p).saturating_add(rd64(&d, f)).saturating_add(rd64(&d, c))
            };
            (token_amount(&rem[6])?.saturating_sub(parked(qi)), token_amount(&rem[7])?.saturating_sub(parked(ti)))
        } else {
            return err!(CharityError::WrongSwapProgram);
        };
        require!(quote_reserve > 0 && token_reserve > 0, CharityError::WrongPool);
        require!(amount_in <= quote_reserve / BURN_MAX_SHARE, CharityError::BurnTooLarge);
        let ideal = (token_reserve as u128 * amount_in as u128 / (quote_reserve as u128 + amount_in as u128)) as u64;
        let min_out = (ideal as u128 * BURN_MIN_OUT_BPS as u128 / BPS as u128) as u64;

        let seeds: &[&[u8]] = &[b"vault", mint_key.as_ref(), &[t.vault_bump]];
        // review v2 finding 2: the vault must cover everything it owes before a burn spends any of it
        if native {
            require!(ctx.accounts.vault.lamports() >= effective_floor(t)? + held_total(t), CharityError::VaultShort);
        } else {
            require!(token_amount(&ctx.accounts.vault_quote.to_account_info())? >= held_total(t), CharityError::VaultShort);
        }
        if native {
            system_program::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer { from: ctx.accounts.vault.to_account_info(), to: ctx.accounts.vault_quote.to_account_info() },
                    &[seeds],
                ),
                amount_in,
            )?;
            token::sync_native(CpiContext::new(ctx.accounts.quote_program.to_account_info(), token::SyncNative { account: ctx.accounts.vault_quote.to_account_info() }))?;
        }
        ctx.accounts.vault_token.reload()?;
        let pre_q = token_amount(&ctx.accounts.vault_quote.to_account_info())?;
        let pre_tok = ctx.accounts.vault_token.amount;
        let pre_lamports = ctx.accounts.vault.lamports();

        let metas: Vec<AccountMeta> = rem.iter().map(|a| AccountMeta { pubkey: a.key(), is_signer: a.key() == vault_key || a.is_signer, is_writable: a.is_writable }).collect();
        let mut infos: Vec<AccountInfo<'info>> = rem.to_vec();
        infos.push(ctx.accounts.vault.to_account_info());
        infos.push(ctx.accounts.swap_program.to_account_info());
        invoke_signed(&Instruction { program_id: swap_program, accounts: metas, data: swap_data }, &infos, &[seeds])?;

        ctx.accounts.vault_token.reload()?;
        require!(ctx.accounts.vault.lamports() >= pre_lamports, CharityError::SwapTookTooMuch);
        let post_q = token_amount(&ctx.accounts.vault_quote.to_account_info())?;
        let spent = pre_q.checked_sub(post_q).ok_or(CharityError::SwapTookTooMuch)?;
        require!(spent <= amount_in, CharityError::SwapTookTooMuch);
        let got = ctx.accounts.vault_token.amount.checked_sub(pre_tok).ok_or(CharityError::SlippageExceeded)?;
        require!(got > 0 && got >= min_out, CharityError::SlippageExceeded);

        // SOL pairs: anything left wrapped goes back to the vault as SOL (unsplit again)
        if native && post_q > 0 {
            token::close_account(CpiContext::new_with_signer(
                ctx.accounts.quote_program.to_account_info(),
                token::CloseAccount { account: ctx.accounts.vault_quote.to_account_info(), destination: ctx.accounts.vault.to_account_info(), authority: ctx.accounts.vault.to_account_info() },
                &[seeds],
            ))?;
        }
        let burned = ctx.accounts.vault_token.amount;
        token_interface::burn(
            CpiContext::new_with_signer(
                ctx.accounts.token_2022_program.to_account_info(),
                token_interface::Burn { mint: ctx.accounts.mint.to_account_info(), from: ctx.accounts.vault_token.to_account_info(), authority: ctx.accounts.vault.to_account_info() },
                &[seeds],
            ),
            burned,
        )?;
        let t = &mut ctx.accounts.terms;
        t.owed[i] -= spent;
        t.paid[i] += spent;
        emit!(Burned { mint: t.mint, spent, burned });
        Ok(())
    }
}

fn is_native(t: &Terms) -> bool {
    t.quote_mint == ids::WSOL
}

fn rd64(d: &[u8], o: usize) -> u64 {
    u64::from_le_bytes(d[o..o + 8].try_into().unwrap())
}

/// An SPL / Token-2022 account's amount (same offset in both).
fn token_amount(a: &AccountInfo) -> Result<u64> {
    require!(*a.owner == ids::TOKEN || *a.owner == ids::TOKEN_2022, CharityError::BadAccount);
    let d = a.try_borrow_data()?;
    require!(d.len() >= 72, CharityError::BadAccount);
    Ok(rd64(&d, 64))
}

/// What the vault holds in quote units: lamports on a SOL pair, its quote ATA on a token pair
/// (a missing ATA = nothing forwarded yet = 0).
fn vault_balance(t: &Terms, vault: &SystemAccount, vault_quote: &AccountInfo) -> Result<u64> {
    if is_native(t) {
        return Ok(vault.lamports());
    }
    require_keys_eq!(vault_quote.key(), get_associated_token_address_with_program_id(&vault.key(), &t.quote_mint, &t.quote_program), CharityError::BadAccount);
    if vault_quote.data_is_empty() {
        return Ok(0);
    }
    token_amount(vault_quote)
}

fn effective_floor(t: &Terms) -> Result<u64> {
    Ok(t.floor.max(Rent::get()?.minimum_balance(0)))
}

fn held_total(t: &Terms) -> u64 {
    t.owed.iter().sum::<u64>() + t.charity_owed
}

fn pay_out_native<'info>(vault: &SystemAccount<'info>, to: &AccountInfo<'info>, system: &Program<'info, System>, t: &Terms, amount: u64) -> Result<()> {
    require!(vault.lamports() >= effective_floor(t)? + held_total(t), CharityError::VaultShort);
    let seeds: &[&[u8]] = &[b"vault", t.mint.as_ref(), &[t.vault_bump]];
    system_program::transfer(
        CpiContext::new_with_signer(system.to_account_info(), system_program::Transfer { from: vault.to_account_info(), to: to.clone() }, &[seeds]),
        amount,
    )
}

fn pay_out_token<'info>(
    vault: &SystemAccount<'info>,
    vault_quote: &InterfaceAccount<'info, ITokenAccount>,
    quote_mint: &InterfaceAccount<'info, IMint>,
    to: &InterfaceAccount<'info, ITokenAccount>,
    prog: &Interface<'info, TokenInterface>,
    t: &Terms,
    amount: u64,
) -> Result<()> {
    require_keys_eq!(quote_mint.key(), t.quote_mint, CharityError::BadAccount);
    require_keys_eq!(prog.key(), t.quote_program, CharityError::BadAccount);
    require_keys_eq!(vault_quote.key(), get_associated_token_address_with_program_id(&vault.key(), &t.quote_mint, &t.quote_program), CharityError::BadAccount);
    require_keys_eq!(to.mint, t.quote_mint, CharityError::WrongRecipient);
    require_keys_neq!(to.key(), vault_quote.key(), CharityError::WrongRecipient);
    require!(vault_quote.amount >= held_total(t), CharityError::VaultShort);
    let seeds: &[&[u8]] = &[b"vault", t.mint.as_ref(), &[t.vault_bump]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            prog.to_account_info(),
            token_interface::TransferChecked { from: vault_quote.to_account_info(), mint: quote_mint.to_account_info(), to: to.to_account_info(), authority: vault.to_account_info() },
            &[seeds],
        ),
        amount,
        quote_mint.decimals,
    )
}

// ---------------------------------------------------------------- state

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    pub keeper: Pubkey,
    pub claims_signer: Pubkey,
    pub min_charity_bps: u16,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, InitSpace, PartialEq, Eq, Debug)]
pub struct Leg {
    pub kind: u8,
    pub bps: u16,
    pub wallet: Pubkey,
    pub id: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct LegArg {
    pub kind: u8,
    pub bps: u16,
    pub wallet: Pubkey,
    pub id: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Terms {
    pub mint: Pubkey,
    pub creator: Pubkey,
    pub config_id: Pubkey,
    /// The launch's quote token (WSOL = a SOL pair, paid in native SOL). All amounts below are in it.
    pub quote_mint: Pubkey,
    pub quote_program: Pubkey,
    pub charity_bps: u16,
    pub n_legs: u8,
    pub legs: [Leg; MAX_LEGS],
    pub owed: [u64; MAX_LEGS],
    pub paid: [u64; MAX_LEGS],
    /// Lifetime donated in the quote token (SOL pairs: lamports).
    pub donated: u64,
    /// Booked to the charity in the quote token, not yet donated or converted.
    pub charity_owed: u64,
    /// SOL (lamports) `convert` produced for the charity, not yet donated. Token pairs only.
    pub charity_sol_owed: u64,
    /// Lifetime donated as converted SOL (lamports). Token pairs only.
    pub donated_sol: u64,
    pub floor: u64,
    pub registered_at: i64,
    pub vault_bump: u8,
    pub bump: u8,
}

// ---------------------------------------------------------------- accounts

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()) @ CharityError::Unauthorized)]
    pub program: Program<'info, crate::program::StonkCharity>,
    #[account(constraint = program_data.upgrade_authority_address == Some(payer.key()) @ CharityError::Unauthorized)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin @ CharityError::Unauthorized)]
    pub config: Account<'info, Config>,
}

#[derive(Accounts)]
pub struct Register<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub mint: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(init, payer = payer, space = 8 + Terms::INIT_SPACE, seeds = [b"terms", mint.key().as_ref()], bump)]
    pub terms: Account<'info, Terms>,
    #[account(mut, seeds = [b"vault", mint.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: the launch's quote mint, checked in the handler (owner = a token program).
    pub quote_mint: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Split<'info> {
    #[account(mut, seeds = [b"terms", terms.mint.as_ref()], bump = terms.bump)]
    pub terms: Account<'info, Terms>,
    #[account(seeds = [b"vault", terms.mint.as_ref()], bump = terms.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: the vault's quote ATA on token pairs (checked); anything on SOL pairs.
    pub vault_quote: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Donate<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [b"terms", terms.mint.as_ref()], bump = terms.bump)]
    pub terms: Account<'info, Terms>,
    #[account(mut, seeds = [b"vault", terms.mint.as_ref()], bump = terms.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: the vault's ATA of `donate_mint` (checked).
    #[account(mut)]
    pub vault_source: UncheckedAccount<'info>,
    /// CHECK: WSOL or the quote mint, by source (checked).
    #[account(mut)]
    pub donate_mint: UncheckedAccount<'info>,
    /// CHECK: relay PDA, seeds checked by the relay.
    #[account(mut)]
    pub epoch_tracker: UncheckedAccount<'info>,
    /// CHECK: relay PDA, seeds checked by the relay.
    #[account(mut)]
    pub debouncer: UncheckedAccount<'info>,
    /// CHECK: relay PDA's ATA, checked by the relay.
    #[account(mut)]
    pub debouncer_token_account: UncheckedAccount<'info>,
    /// CHECK: relay PDA, checked by the relay.
    pub mint_whitelist: UncheckedAccount<'info>,
    /// CHECK: relay event authority, checked by the relay.
    pub relay_event_authority: UncheckedAccount<'info>,
    /// CHECK: pinned to donate.gg's relay.
    #[account(address = ids::RELAY)]
    pub relay_program: UncheckedAccount<'info>,
    /// CHECK: the token program of `donate_mint` (checked).
    pub source_token_program: UncheckedAccount<'info>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Convert<'info> {
    #[account(mut, address = config.keeper @ CharityError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"terms", terms.mint.as_ref()], bump = terms.bump)]
    pub terms: Account<'info, Terms>,
    #[account(mut, seeds = [b"vault", terms.mint.as_ref()], bump = terms.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: the quote mint (checked).
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK: the vault's quote ATA (checked).
    #[account(mut)]
    pub vault_quote: UncheckedAccount<'info>,
    #[account(mut, associated_token::mint = wsol_mint, associated_token::authority = vault, associated_token::token_program = token_program)]
    pub vault_wsol: Account<'info, token::TokenAccount>,
    #[account(address = ids::WSOL)]
    pub wsol_mint: Account<'info, token::Mint>,
    /// CHECK: Jupiter only, checked in the handler.
    pub swap_program: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PayWallet<'info> {
    #[account(mut, seeds = [b"terms", terms.mint.as_ref()], bump = terms.bump)]
    pub terms: Account<'info, Terms>,
    #[account(mut, seeds = [b"vault", terms.mint.as_ref()], bump = terms.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: compared with the leg's wallet.
    #[account(mut)]
    pub recipient: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PayWalletToken<'info> {
    #[account(mut, seeds = [b"terms", terms.mint.as_ref()], bump = terms.bump)]
    pub terms: Account<'info, Terms>,
    #[account(seeds = [b"vault", terms.mint.as_ref()], bump = terms.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, token::token_program = quote_program)]
    pub vault_quote: InterfaceAccount<'info, ITokenAccount>,
    #[account(mint::token_program = quote_program)]
    pub quote_mint: InterfaceAccount<'info, IMint>,
    #[account(mut, token::token_program = quote_program)]
    pub recipient_token: InterfaceAccount<'info, ITokenAccount>,
    pub quote_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct ClaimAccount<'info> {
    #[account(address = config.claims_signer @ CharityError::Unauthorized)]
    pub claims_signer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"terms", terms.mint.as_ref()], bump = terms.bump)]
    pub terms: Account<'info, Terms>,
    #[account(mut, seeds = [b"vault", terms.mint.as_ref()], bump = terms.vault_bump)]
    pub vault: SystemAccount<'info>,
    /// CHECK: the wallet the account holder asked to be paid to, bound by the claims signer.
    #[account(mut)]
    pub recipient: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ClaimAccountToken<'info> {
    #[account(address = config.claims_signer @ CharityError::Unauthorized)]
    pub claims_signer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"terms", terms.mint.as_ref()], bump = terms.bump)]
    pub terms: Account<'info, Terms>,
    #[account(seeds = [b"vault", terms.mint.as_ref()], bump = terms.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, token::token_program = quote_program)]
    pub vault_quote: InterfaceAccount<'info, ITokenAccount>,
    #[account(mint::token_program = quote_program)]
    pub quote_mint: InterfaceAccount<'info, IMint>,
    #[account(mut, token::token_program = quote_program)]
    pub recipient_token: InterfaceAccount<'info, ITokenAccount>,
    pub quote_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct Burn<'info> {
    #[account(mut, address = config.keeper @ CharityError::Unauthorized)]
    pub keeper: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"terms", terms.mint.as_ref()], bump = terms.bump)]
    pub terms: Account<'info, Terms>,
    #[account(mut, seeds = [b"vault", terms.mint.as_ref()], bump = terms.vault_bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, address = terms.mint @ CharityError::BadAccount, mint::token_program = token_2022_program)]
    pub mint: InterfaceAccount<'info, IMint>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = vault, associated_token::token_program = token_2022_program)]
    pub vault_token: InterfaceAccount<'info, ITokenAccount>,
    /// CHECK: the vault's quote ATA (WSOL ATA on SOL pairs), checked in the handler.
    #[account(mut)]
    pub vault_quote: UncheckedAccount<'info>,
    /// CHECK: the quote mint (checked).
    pub quote_mint: UncheckedAccount<'info>,
    /// CHECK: LaunchLab or CPMM only, checked in the handler.
    pub swap_program: UncheckedAccount<'info>,
    /// CHECK: the quote's token program (classic on SOL pairs), checked in the handler.
    pub quote_program: UncheckedAccount<'info>,
    pub token_2022_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

// ---------------------------------------------------------------- events, errors

#[event]
pub struct Registered {
    pub mint: Pubkey,
    pub creator: Pubkey,
    pub config_id: Pubkey,
    pub charity_bps: u16,
    pub vault: Pubkey,
    pub quote_mint: Pubkey,
}

#[event]
pub struct Booked {
    pub mint: Pubkey,
    pub to_charity: u64,
    pub to_legs: u64,
}

#[event]
pub struct Donated {
    pub mint: Pubkey,
    pub config_id: Pubkey,
    /// What reached the relay: WSOL (native or converted) or the quote mint.
    pub asset: Pubkey,
    pub amount: u64,
    pub total_donated: u64,
}

#[event]
pub struct Converted {
    pub mint: Pubkey,
    pub spent: u64,
    pub got: u64,
}

#[event]
pub struct LegPaid {
    pub mint: Pubkey,
    pub leg: u8,
    pub kind: u8,
    pub to: Pubkey,
    pub amount: u64,
}

#[event]
pub struct Burned {
    pub mint: Pubkey,
    pub spent: u64,
    pub burned: u64,
}

#[event]
pub struct RolesSet {
    pub keeper: Pubkey,
    pub claims_signer: Pubkey,
}

#[error_code]
pub enum CharityError {
    #[msg("Only the right key may do this")]
    Unauthorized,
    #[msg("The mint already exists: terms must be written before the launch")]
    MintExists,
    #[msg("No charity named")]
    BadCharity,
    #[msg("The charity share is below the minimum")]
    CharityShareTooLow,
    #[msg("Too many remainder legs")]
    TooManyLegs,
    #[msg("A remainder leg is malformed")]
    BadLeg,
    #[msg("Two legs name the same recipient")]
    DuplicateLeg,
    #[msg("Charity share and legs must add up to 100%")]
    SplitMustAddUp,
    #[msg("Basis points out of range")]
    BadBps,
    #[msg("Nothing new to split")]
    NothingToDistribute,
    #[msg("Nothing owed")]
    NothingOwed,
    #[msg("That is not this leg's wallet")]
    WrongRecipient,
    #[msg("The vault holds less than it owes")]
    VaultShort,
    #[msg("Wrong account")]
    BadAccount,
    #[msg("Burns swap on LaunchLab or CPMM only; conversions on Jupiter only")]
    WrongSwapProgram,
    #[msg("The swap moved more than it was given")]
    SwapTookTooMuch,
    #[msg("The swap returned less than the minimum")]
    SlippageExceeded,
    #[msg("That swap instruction or its accounts are not the launch's own buy")]
    WrongSwap,
    #[msg("That is not the launch's own pool")]
    WrongPool,
    #[msg("A burn may spend at most 1% of the pool's quote side at once")]
    BurnTooLarge,
    #[msg("The donation relay moved more than the charity's share")]
    RelayTookTooMuch,
    #[msg("The quote is not a token mint")]
    BadQuote,
    #[msg("That source does not fit this launch's pair")]
    WrongSource,
}
