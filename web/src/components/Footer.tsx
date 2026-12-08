import { GITHUB_HANDLE, GITHUB_URL, X_HANDLE, X_URL } from '../lib/brand.ts'
import { accountUrl } from '../lib/format.ts'
import { CHARITY_PROGRAM } from '../lib/constants.ts'
import { CHARITIES_PAGE, CLAIM, EXPLORE, HOW, LAUNCH } from '../lib/router.ts'
import { Link } from './Link.tsx'
import { GithubIcon, Mark, XIcon } from './Header.tsx'

export function Footer() {
  return (
    <footer className="ftr">
      <div className="wrap">
        <div className="ftr__grid">
          <div>
            <div className="ftr__brand">
              <Mark />
              <span className="hdr__name">Stonk Charity</span>
            </div>
            <p className="ftr__tag">Launch a token on StonkFun and its trading fees go to a charity, for good.</p>
          </div>

          <div>
            <h4>Site</h4>
            <div className="ftr__links">
              <Link to={LAUNCH}>Launch</Link>
              <Link to={EXPLORE}>Explore</Link>
              <Link to={CHARITIES_PAGE}>Charities</Link>
              <Link to={HOW}>How it works</Link>
              <Link to={CLAIM}>Claim fees</Link>
            </div>
          </div>

          <div>
            <h4>On chain</h4>
            <div className="ftr__links">
              <a href={accountUrl(CHARITY_PROGRAM)} target="_blank" rel="noreferrer noopener">Stonk Charity program</a>
              <a href="https://stonkfun.xyz" target="_blank" rel="noreferrer noopener">StonkFun</a>
              <a href="https://www.donate.gg" target="_blank" rel="noreferrer noopener">Donate.gg</a>
            </div>
          </div>

          <div>
            <h4>Elsewhere</h4>
            <div className="ftr__links">
              <a className="ftr__social" href={X_URL} target="_blank" rel="noreferrer noopener">
                <span className="hdr__x"><XIcon /></span>
                {X_HANDLE}
              </a>
              <a className="ftr__social" href={GITHUB_URL} target="_blank" rel="noreferrer noopener">
                <span className="hdr__x"><GithubIcon /></span>
                {GITHUB_HANDLE}
              </a>
            </div>
          </div>
        </div>
      </div>
    </footer>
  )
}
