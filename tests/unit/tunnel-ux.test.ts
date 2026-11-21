import { describe, expect, it } from 'vitest'
import {
  parsePort,
  presetDraft,
  type TunnelDraft,
} from '../../src/renderer/features/tunnels/tunnel-draft'
import { tunnelWebUrl } from '../../src/shared/tunnels'

const empty: TunnelDraft = {
  name: 'old',
  hostId: 'h',
  type: 'dynamic',
  shared: true,
  bindPort: '',
  targetHost: '',
  targetPort: '',
  autoStart: true,
  preset: undefined,
}

describe('tunnel presets', () => {
  it('fill in the usual database ports, keeping the host and switches', () => {
    expect(presetDraft('postgres', empty)).toMatchObject({
      type: 'local',
      bindPort: '5432',
      targetHost: 'localhost',
      targetPort: '5432',
      preset: 'postgres',
      name: '',
      hostId: 'h',
      shared: true,
      autoStart: true,
    })
    expect(presetDraft('mysql', empty).targetPort).toBe('3306')
    expect(presetDraft('redis', empty).targetPort).toBe('6379')
  })

  it('make a web panel local and a shared app remote', () => {
    expect(presetDraft('web', empty)).toMatchObject({ type: 'local', targetPort: '8080' })
    expect(presetDraft('share', empty)).toMatchObject({
      type: 'remote',
      bindPort: '8080',
      targetHost: '127.0.0.1',
      targetPort: '3000',
    })
  })

  it('read ports typed in the form', () => {
    expect(parsePort(' 5432 ')).toBe(5432)
    expect(parsePort('0')).toBeNull()
    expect(parsePort('65536')).toBeNull()
    expect(parsePort('80.5')).toBeNull()
    expect(parsePort('')).toBeNull()
  })
})

describe('Open in browser', () => {
  const local = { type: 'local' as const, bindHost: '127.0.0.1', bindPort: 18080 }
  it('is offered for web panels and the usual web ports, on localhost', () => {
    expect(tunnelWebUrl({ ...local, preset: 'web', targetPort: 9999 })).toBe(
      'http://localhost:18080/',
    )
    expect(tunnelWebUrl({ ...local, targetPort: 443 })).toBe('https://localhost:18080/')
    expect(tunnelWebUrl({ ...local, bindHost: '0.0.0.0', targetPort: 8080 })).toBe(
      'http://localhost:18080/',
    )
  })

  it('is not offered for databases, remote tunnels or proxies', () => {
    expect(tunnelWebUrl({ ...local, preset: 'postgres', targetPort: 5432 })).toBeNull()
    expect(tunnelWebUrl({ ...local, type: 'remote', targetPort: 8080 })).toBeNull()
    expect(tunnelWebUrl({ ...local, type: 'dynamic' })).toBeNull()
  })
})
