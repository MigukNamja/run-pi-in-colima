import { QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import { queryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import type { ApiRun, RunStatus } from '@open-mercato/cezar-api-client'
import { RunHeader } from './run-header'
import { run, jsonResponse, stubFetch, type SentRequest, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()
