import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  GEMINI_MODEL_CHAIN,
  DEFAULT_GEMINI_MODEL,
  MIN_MAJOR_VERSION,
  isSupportedGeminiModel,
  buildCandidateModels,
} from '../src/config/geminiModels.js';

describe('Gemini model selection', () => {
  it('accepts Gemini 3.x and newer', () => {
    assert.equal(isSupportedGeminiModel('gemini-3.5-flash-lite'), true);
    assert.equal(isSupportedGeminiModel('gemini-3.5-flash'), true);
    assert.equal(isSupportedGeminiModel('gemini-3-pro'), true);
    assert.equal(isSupportedGeminiModel('gemini-4.0-flash'), true);
    assert.equal(isSupportedGeminiModel('gemini-10-flash'), true);
  });

  it('rejects Gemini below the supported major version', () => {
    assert.equal(isSupportedGeminiModel('gemini-2.5-flash'), false);
    assert.equal(isSupportedGeminiModel('gemini-2.0-flash'), false);
    assert.equal(isSupportedGeminiModel('gemini-1.5-pro'), false);
  });

  it('rejects unparseable or non-Gemini names', () => {
    assert.equal(isSupportedGeminiModel(''), false);
    assert.equal(isSupportedGeminiModel(null), false);
    assert.equal(isSupportedGeminiModel(undefined), false);
    assert.equal(isSupportedGeminiModel('gpt-4o-mini'), false);
    assert.equal(isSupportedGeminiModel('gemini-flash'), false);
  });

  it('tolerates the "models/" prefix the API returns', () => {
    assert.equal(isSupportedGeminiModel('models/gemini-3.5-flash'), true);
    assert.equal(isSupportedGeminiModel('models/gemini-1.5-flash'), false);
  });

  it('puts a supported preferred model first, without duplicating it', () => {
    const candidates = buildCandidateModels('gemini-3.5-flash');
    assert.equal(candidates[0], 'gemini-3.5-flash');
    assert.equal(new Set(candidates).size, candidates.length);
  });

  it('drops an unsupported preferred model instead of trying it first', () => {
    const candidates = buildCandidateModels('gemini-1.5-pro');
    assert.equal(candidates.includes('gemini-1.5-pro'), false);
    assert.deepEqual(candidates, [...GEMINI_MODEL_CHAIN]);
  });

  it('falls back to the chain when no model is configured', () => {
    assert.deepEqual(buildCandidateModels(''), [...GEMINI_MODEL_CHAIN]);
    assert.deepEqual(buildCandidateModels(null), [...GEMINI_MODEL_CHAIN]);
  });

  it('never offers an unsupported model as a candidate', () => {
    for (const preferred of ['gemini-1.5-flash', 'gemini-2.5-flash', 'nonsense', '']) {
      for (const model of buildCandidateModels(preferred)) {
        assert.equal(isSupportedGeminiModel(model), true, `${model} leaked into the chain`);
      }
    }
  });

  it('defaults to the head of the chain, which is itself supported', () => {
    assert.equal(DEFAULT_GEMINI_MODEL, GEMINI_MODEL_CHAIN[0]);
    assert.equal(isSupportedGeminiModel(DEFAULT_GEMINI_MODEL), true);
    assert.equal(MIN_MAJOR_VERSION, 3);
  });
});
