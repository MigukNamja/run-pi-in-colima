import { QueryClientProvider } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { BrowserRouter } from 'react-router'

import { GlobalEventsProvider } from './api/global-events'
import { HostUsageProvider } from './api/host-usage'
import { createQueryClient } from './api/query-client'
import { keepFirstScreenPersisted, restoreFirstScreen } from './api/query-persist'
import { AppShellContainer } from './components/app-shell-container'
import { AppearanceProvider } from './components/appearance-provider'
import { LastLocationController } from './components/last-location-controller'
import { ReferenceStatusRegistry } from './components/reference-status'
import { RunNotifications } from './components/run-notifications'
import { StarPromo } from './components/star-promo'
import { ThemeProvider } from './components/theme-provider'
import { Toaster } from './components/ui/toaster'
import { Telemetry } from './lib/telemetry'
import { AppRoutes } from './routes'

/** Real URLs, no basename: the cockpit is always mounted at the origin root, and the server
 *  serves index.html for every non-/api GET (src/server/static-ui.ts), so a deep link like
 *  `/tasks/:id/changes` cold-loads and survives a refresh.
 *
 *  The shell is inside BrowserRouter because its nav reads the current location, and inside
 *  QueryClientProvider because its chips read `/api/health` and `/api/todos`. Each chip renders
 *  nothing until its query answers — no placeholder that would read as real data.
 *
 *  GlobalEventsProvider sits here, at the root, because the app gets exactly one `/api/events`
 *  stream: it is mounted for the app's whole life, above every route, so navigating never drops
 *  and reopens it — and it publishes the live usage map to anything below.
 */
export function App() {
  const [persisted] = useState(() => restoreFirstScreen(createQueryClient()))
  const queryClient = persisted.queryClient
  useEffect(() => keepFirstScreenPersisted(persisted), [persisted])

  return (
    <QueryClientProvider client={queryClient}>
      <GlobalEventsProvider>
        {}
        <HostUsageProvider>
          {}
          <StarPromo />
          <ThemeProvider>
            {}
            <AppearanceProvider>
              <BrowserRouter>
                <LastLocationController />
                {}
                <RunNotifications />
                {}
                <Telemetry />
                {}
                <ReferenceStatusRegistry>
                  <AppShellContainer>
                    <AppRoutes />
                  </AppShellContainer>
                </ReferenceStatusRegistry>
                {}
                <Toaster />
              </BrowserRouter>
            </AppearanceProvider>
          </ThemeProvider>
        </HostUsageProvider>
      </GlobalEventsProvider>
    </QueryClientProvider>
  )
}
