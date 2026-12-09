import { WalletProvider } from './lib/wallet.tsx'
import { SessionProvider } from './lib/session.tsx'
import { SiteProvider } from './lib/site.tsx'
import { DataProvider } from './lib/data.tsx'
import { useRoute } from './lib/router.ts'
import { Header } from './components/Header.tsx'
import { Hero } from './components/Hero.tsx'
import { HowItWorks } from './components/HowItWorks.tsx'
import { HowItWorksPage } from './components/HowItWorksPage.tsx'
import { LaunchForm } from './components/LaunchForm.tsx'
import { Launches } from './components/Launches.tsx'
import { Donations } from './components/Donations.tsx'
import { Explore } from './components/Explore.tsx'
import { Charities } from './components/Charities.tsx'
import { MyTokens } from './components/MyTokens.tsx'
import { Claim } from './components/Claim.tsx'
import { TokenPage } from './components/TokenPage.tsx'
import { AdminUpgrade } from './components/AdminUpgrade.tsx'
import { AdminClose } from './components/AdminClose.tsx'
import { Footer } from './components/Footer.tsx'

function Site() {
  const route = useRoute()
  return (
    <>
      <Header route={route} />
      <main>
        {route.name === 'token' ? <TokenPage mint={route.mint} />
          : route.name === 'admin-upgrade' ? <AdminUpgrade />
          : route.name === 'admin-close' ? <AdminClose />
          : route.name === 'mine' ? <MyTokens />
          : route.name === 'claim' ? <Claim />
          : route.name === 'how' ? <HowItWorksPage />
          : route.name === 'charities' ? <Charities />
          : route.name === 'explore' ? <Explore />
          : route.name === 'launch' ? <LaunchForm />
          : (
            <>
              <Hero />
              <HowItWorks />
              <Launches />
              <Donations />
            </>
          )}
      </main>
      <Footer />
    </>
  )
}

/* ⚠ The session sits inside the wallet provider: the claim page needs both identities at once. */
export default function App() {
  return (
    <WalletProvider>
      <SessionProvider>
        <SiteProvider>
          <DataProvider>
            <Site />
          </DataProvider>
        </SiteProvider>
      </SessionProvider>
    </WalletProvider>
  )
}
