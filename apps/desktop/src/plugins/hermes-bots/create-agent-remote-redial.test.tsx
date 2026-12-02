/**
 * New Bot on another machine runs through the real gateway pool: the SDK's
 * profile router, the secondary-socket registry and the JSON-RPC client. Only
 * Electron's connection lookup and the socket transport are stubbed.
 *
 * A background request to the target that failed a moment earlier leaves the
 * pool fast-failing background callers: a failed dial opens a cool-down, a
 * sign-in rejection is cached. The dialog's calls answer the user's own
 * click, so they must dial straight through either one.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { controlUnder, createAgentHarness } from './create-agent-test-utils'
import { translateBots } from './i18n-test-helper'

const mocks = await vi.hoisted(async () => (await import('./create-agent-test-utils')).createMocks())

vi.mock('@hermes/plugin-sdk', async importOriginal =>
  (await import('./create-agent-test-utils')).sdkMock(await importOriginal(), mocks, () => translateBots)
)
vi.mock('./canonical-chat', () => ({ createCanonicalChat: mocks.createCanonicalChat }))
vi.mock('./profile-ops', () => ({ deleteBot: mocks.deleteBot }))
vi.mock('./data', async importOriginal => ({ ...(await importOriginal<object>()), saveBotMeta: mocks.saveBotMeta }))

const { renderDialog } = createAgentHarness(mocks)

const studio = {
  authMode: 'token',
  baseUrl: 'https://studio.invalid',
  mode: 'remote',
  profile: 'default',
  token: 'fake-test-token',
  wsUrl: 'wss://studio.invalid/api/ws?token=fake-test-token'
}

let teardown = () => undefined

afterEach(() => {
  teardown()
  delete (window as unknown as { hermesDesktop?: unknown }).hermesDesktop
})

describe('a New Bot remote target whose backend just refused a background request', () => {
  it.each([
    ['a failed dial opened the cool-down', new Error('connect ECONNREFUSED')],
    ['a sign-in rejection is cached', Object.assign(new Error('sign in again'), { needsOauthLogin: true })]
  ])('still creates the draft there when %s', async (_case, refusal) => {
    mocks.connections.mockResolvedValue([
      { id: 'local', label: 'This Mac' },
      { id: 'studio', label: 'Studio' }
    ])
    await renderDialog(true)

    // renderDialog reset the module graph: bind to the instances the dialog now uses.
    const { requestPluginProfile } = await import('@/sdk/profile-request')
    const { closeSecondaryGateways, requestGatewayForAgent } = await import('@/store/gateway')
    const { JsonRpcGatewayClient } = await import('@hermes/shared')

    const wire: Array<[string, Record<string, unknown>]> = []

    const spies = [
      // Held still so the 300 ms cool-down cannot lapse before the click.
      vi.spyOn(Date, 'now').mockReturnValue(1_000_000),
      vi.spyOn(JsonRpcGatewayClient.prototype, 'connect').mockResolvedValue(),
      vi.spyOn(JsonRpcGatewayClient.prototype, 'request').mockImplementation(async (method, params) => {
        wire.push([method, params as Record<string, unknown>])

        return {} as never
      })
    ]

    teardown = () => {
      closeSecondaryGateways()
      spies.forEach(spy => spy.mockRestore())
    }

    const getConnectionFor = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValue(studio)

    ;(window as unknown as { hermesDesktop: unknown }).hermesDesktop = {
      getConnectionFor,
      getGatewayWsUrlFor: async () => 'wss://studio.invalid/api/ws?native_dial=fixture&ticket=fixture'
    }
    mocks.requestProfile.mockImplementation(requestPluginProfile as never)

    // A roster poll (background) could not reach Studio's backend.
    await expect(requestGatewayForAgent('studio', 'default', 'profiles.list')).rejects.toThrow(refusal.message)

    await screen.findByText('Create on')
    fireEvent.click(controlUnder('Create on'))
    fireEvent.click(await screen.findByRole('option', { name: 'Studio' }))
    fireEvent.click(screen.getByRole('button', { name: 'Capabilities' }))

    await waitFor(() =>
      expect(wire).toContainEqual(['profiles.create', expect.objectContaining({ name: 'inbox-triage' })])
    )
    expect(mocks.notifyError).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(mocks.skillsView.at(-1)).toMatchObject({ fixedConnection: 'studio', fixedProfile: 'inbox-triage' })
    )
  })
})
