import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetToasts } from '@/components/ui/toaster'
import { createQueryClient } from '@/api/query-client'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { ThreadView } from './task-thread'
import { reduceThread } from './thread-state'
import { EVENTS, run, withDrafts } from './task-thread-test-helpers'


