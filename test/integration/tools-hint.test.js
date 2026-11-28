import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTools } from '../../host/tools.js'
import { AcpError, ACP_ERROR } from '../../host/errors.js'

/** A service that fails in the two shapes the hint policy must distinguish. */
function failingService(code) {
  return {
    defaultTargetId: () => 'omp',
    async probe() { throw new AcpError(code, 'probe failed while calling the peer', { target: 'omp' }) },
    async prompt() { throw new AcpError(code, 'prompt failed', { sessionId: 's1', target: 'omp' }) },
  }
}

const toolOf = (service, name, config = {}) => createTools(service, { config }).find(tool => tool.name === name)

test('a capability-shaped tool error ends with the refresh recommendation', async () => {
  const tools = toolOf(failingService(ACP_ERROR.METHOD_UNSUPPORTED), 'acp_probe')
  await assert.rejects(tools.execute({ target: 'omp', depth: 'shallow' }, { agent: undefined }), error => {
    assert.equal(error.code, 'ACP_METHOD_UNSUPPORTED')
    assert.match(error.message, /Strong recommendation/)
    assert.match(error.message, /"target":"omp"/)
    assert.equal(error.message.trimEnd().endsWith('until that refresh completes.'), true)
    assert.equal(error.details.probeHinted, true)
    return true
  })
})

test('a spawn-shaped error gets the hint, a run conflict does not', async () => {
  const spawn = toolOf(failingService(ACP_ERROR.SPAWN_FAILED), 'acp_probe')
  await assert.rejects(spawn.execute({ target: 'opencode' }, { agent: undefined }), error => {
    assert.match(error.message, /a different candidate path may now be the right one/)
    return true
  })
  const conflict = toolOf(failingService(ACP_ERROR.RUN_CONFLICT), 'acp_prompt')
  await assert.rejects(conflict.execute({ prompt: 'hi' }, { agent: undefined }), error => {
    assert.equal(error.message.includes('Strong recommendation'), false)
    assert.equal(error.details.probeHinted, undefined)
    return true
  })
})

test('the hint policy can be switched off', async () => {
  const tools = toolOf(failingService(ACP_ERROR.METHOD_UNSUPPORTED), 'acp_probe', { probe: { hintOnError: false } })
  await assert.rejects(tools.execute({ target: 'omp' }, { agent: undefined }), error => {
    assert.equal(error.message.includes('Strong recommendation'), false)
    return true
  })
})

test('the hint defaults on when the config field is absent', async () => {
  const tools = toolOf(failingService(ACP_ERROR.UNAVAILABLE), 'acp_probe', {})
  await assert.rejects(tools.execute({}, { agent: undefined }), error => {
    assert.match(error.message, /Strong recommendation/)
    assert.match(error.message, /"target":"omp"/)
    return true
  })
})

test('argument errors never carry the hint', async () => {
  const tools = toolOf(failingService(ACP_ERROR.METHOD_UNSUPPORTED), 'acp_probe')
  await assert.rejects(tools.execute({ depth: 'wrong-depth' }, { agent: undefined }), error => {
    assert.equal(error.code, 'INVALID_ARGUMENT')
    assert.equal(error.message.includes('Strong recommendation'), false)
    return true
  })
})
