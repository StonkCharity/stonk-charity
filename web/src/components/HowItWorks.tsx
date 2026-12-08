/** The home page summary. The full explanation, with every program address, is /how-it-works. */
export function HowItWorks() {
  return (
    <section id="how" className="section--alt">
      <div className="wrap">
        <div className="head head--center">
          <p className="eyebrow">How it works</p>
          <h2>Charity tokens on StonkFun</h2>
        </div>
        <div className="steps">
          <div className="step">
            <div className="step__n">01</div>
            <h3>You launch</h3>
            <p>
              Pick a charity and its share, at least half. Your token launches on StonkFun with our
              program's vault as its creator, and the charity and the split are written on chain
              before the token exists.
            </p>
          </div>
          <div className="step">
            <div className="step__n">02</div>
            <h3>Trading earns fees</h3>
            <p>
              StonkFun pays the creator's share of every trade's fee, in the token's pair (SOL or the token it is paired with), to the launch's vault.
              The program books the charity's share first and the rest to the recipients you chose.
            </p>
          </div>
          <div className="step">
            <div className="step__n">03</div>
            <h3>It reaches the charity</h3>
            <p>
              The charity's share is donated through Donate.gg's donation relay on Solana, naming the
              charity in the same transaction. A pair the relay does not take is converted to SOL first. Every donation is on chain and listed here.
            </p>
          </div>
        </div>
      </div>
    </section>
  )
}
