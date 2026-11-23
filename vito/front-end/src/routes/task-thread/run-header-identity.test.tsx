import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { type RunTab } from './run-header'
import { step, run, jsonResponse, stubFetch, renderHeader, renderGitTab, tooltipOf, useRunHeaderLifecycle } from './run-header-test-helpers'

useRunHeaderLifecycle()
