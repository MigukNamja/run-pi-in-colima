import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { commitPrompt, createPrPrompt, fixChecksPrompt, pushPrompt, resolveConflictsPrompt, updateBranchPrompt } from './run-actions'
import { run, jsonResponse, stubFetch, renderHeader, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()
