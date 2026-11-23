import { QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { describe, expect, it } from 'vitest'
import { createQueryClient } from '@/api/query-client'
import type { ApiRun, RunStatus } from '@open-mercato/cezar-api-client'
import { RunHeader } from './run-header'
import { commitPrompt, pushPrompt } from './run-actions'
import { step, run, jsonResponse, stubFetch, renderHeader, gitButtonText, type SentRequest, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()
