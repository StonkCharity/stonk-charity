import { accountUrl, short } from '../lib/format.ts'
import { CHARITY_PROGRAM, LAUNCHLAB_PROGRAM, MIN_CHARITY_BPS, RELAY_PROGRAM } from '../lib/constants.ts'

function ProgramRow({ name, what, address }: { name: string; what: string; address: string }) {
  return (
    <div className="ctr">
      <div className="ctr__id"><span className="ctr__name">{name}</span><span className="ctr__chain">Solana</span></div>
      <p className="ctr__what">{what}</p>
      <a className="ctr__addr mono" href={accountUrl(address)} target="_blank" rel="noreferrer noopener">{short(address, 6)}</a>
    </div>
  )
}

export function HowItWorksPage() {
  return (
    <section className="page">
      <div className="wrap">
        <div className="chead">
          <p className="eyebrow" style={{ justifyContent: 'center' }}>How it works</p>
          <h1 className="chead__h">How charity tokens work</h1>
          <p className="chead__sub">Launch a token on Stonk and choose a charity to receive its trading fees.</p>
          <p className="chead__sub" style={{ marginTop: 12 }}>The charity, the fee split and the fee tier are fixed onchain from the moment the token is created.</p>
        </div>

        <div className="hiw">
          <div className="steps">
            <div className="step">
              <div className="step__n">01</div>
              <h3>Launch a token</h3>
              <p>
                Choose your token's name, ticker and image, a charity, and how the fees are split.
                <br /><br />
                Our program records the charity and the split in the launch's own account, signed by the
                new token's address before that token exists. The token then launches on StonkFun's
                bonding curve, paired with SOL or any token StonkFun lists, with the program's vault for that launch as its creator.
              </p>
            </div>
            <div className="step">
              <div className="step__n">02</div>
              <h3>Every trade earns fees</h3>
              <p>
                StonkFun pays the creator's share of every trade's fee, in the token's pair, to the launch's vault.
                It keeps doing so after the token graduates from its curve to a Raydium pool.
              </p>
            </div>
            <div className="step">
              <div className="step__n">03</div>
              <h3>The program splits the fees</h3>
              <p>
                New fees in the vault are booked by the split fixed at launch, with at least {MIN_CHARITY_BPS / 100}% always to the
                charity. Anyone can trigger a split; our keeper does it automatically.
              </p>
            </div>
            <div className="step">
              <div className="step__n">04</div>
              <h3>The rest of the split</h3>
              <div className="step__body">
                <p>The rest can be shared across up to five destinations:</p>
                <ul className="hiw__list">
                  <li><strong>Wallet:</strong> sent to that wallet in the pair's token, automatically as it builds up. Anyone can send it sooner with Pay now on the token's page.</li>
                  <li><strong>X or GitHub account:</strong> held for that account's numeric id and claimable only by signing in with it.</li>
                  <li><strong>Buyback and burn:</strong> buys the token on its own pool and burns it, permanently reducing the supply.</li>
                </ul>
                <p>These shares are fixed at launch and cannot be changed.</p>
              </div>
            </div>
            <div className="step">
              <div className="step__n">05</div>
              <h3>The charity is paid</h3>
              <p>
                The charity's share is donated through{' '}
                <a href="https://www.donate.gg" target="_blank" rel="noreferrer noopener">Donate.gg</a>'s public
                donation relay on Solana, by the charity's Donate.gg id. A pair the relay does not take
                is converted to SOL first, and the SOL is donated. The program can only send the
                charity's share there; it has no other way out.
              </p>
            </div>
            <div className="step">
              <div className="step__n">06</div>
              <h3>Everything is verifiable</h3>
              <p>
                The charity, the split, every booking, payout, burn and donation of every launch are on
                chain. Every figure on this site is read from there.
              </p>
            </div>
          </div>
        </div>

        <div className="hiw hiw--center">
          <h2 className="hiw__h">Programs</h2>
          <div className="ctrs">
            <ProgramRow name="Stonk Charity" address={CHARITY_PROGRAM}
              what="Records each launch's charity and split, holds its vault, books the fees and pays them out by those terms." />
            <ProgramRow name="Raydium LaunchLab" address={LAUNCHLAB_PROGRAM}
              what="The bonding curve every StonkFun token trades on until it graduates." />
            <ProgramRow name="Donate.gg relay" address={RELAY_PROGRAM}
              what="Donate.gg's public donation relay, the program that pays the charity." />
          </div>
        </div>
      </div>
    </section>
  )
}
