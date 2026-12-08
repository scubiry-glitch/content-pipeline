import { expect, it, vi } from 'vitest';
import { createContentLibraryPipelineDeps } from '../../../src/modules/content-library/adapters/pipeline.js';
import { contentModelRouteIdentity } from '../../../src/modules/content-library/model/provider.js';
import { routerLlm } from '../../../src/modules/content-library/storylines/routerLlm.js';

const {generate}=vi.hoisted(()=>({generate:vi.fn(async()=>({content:'mock result'}))}));
const route = vi.hoisted(() => ({
  getRoutingRules: () => [{ taskType: 'content_library', preferredProvider: 'primary', fallbackProvider: 'fallback', priority: 'quality' }],
  getAvailableProviders: vi.fn(() => ['primary', 'fallback']),
  getModelConfigs: vi.fn(() => ({ primary: { quality: 'm1' }, fallback: { quality: 'm2' } })),
}));
vi.mock('../../../src/providers/index.js', () => ({ getLLMRouter: () => ({ generate, ...route }) }));

it('引擎与故事线复用同一模型入口，保留任务名、系统提示、模型与生成参数',async()=>{
  const deps=createContentLibraryPipelineDeps(async()=>({rows:[]}),undefined,undefined,null);
  expect(deps.llm).toBe(routerLlm);
  expect(await deps.llm.complete('first')).toBe('mock result');
  const options={model:'fixture',responseFormat:'json' as const,maxTokens:32,temperature:0};
  expect(await routerLlm.completeWithSystem('test-system','second',options)).toBe('mock result');
  expect(generate.mock.calls).toEqual([
    ['first','content_library',{model:undefined,maxTokens:undefined,temperature:undefined}],
    ['second','content_library',{...options,systemPrompt:'test-system'}],
  ]);
});

it('限额任务一次预留只走一个供应商，原有手动调用仍可回退', async () => {
  const { LLMRouter, MockProvider } = await vi.importActual<typeof import('../../../src/providers/index.js')>('../../../src/providers/index.js');
  const router = new LLMRouter();
  const primary = new MockProvider();
  const secondary = new MockProvider();
  vi.spyOn(primary, 'getName').mockReturnValue('volcano-engine');
  vi.spyOn(secondary, 'getName').mockReturnValue('siliconflow');
  const first = vi.spyOn(primary, 'generate').mockRejectedValue(new Error('fixture'));
  const fallback = vi.spyOn(secondary, 'generate').mockResolvedValue({ content: 'fixture' } as Awaited<ReturnType<typeof secondary.generate>>);
  router.registerProvider(primary);
  router.registerProvider(secondary);
  await expect(router.generate('p', 'content_library', { allowFallback: false })).rejects.toThrow('fixture');
  expect(first).toHaveBeenCalledTimes(1);
  expect(fallback).toHaveBeenCalledTimes(0);
  await expect(router.generate('p', 'content_library')).resolves.toMatchObject({ content: 'fixture' });
  expect(first).toHaveBeenCalledTimes(2);
  expect(fallback).toHaveBeenCalledTimes(1);
  await routerLlm.completeWithSystem('s', 'p', { allowFallback: false });
  expect(generate).toHaveBeenLastCalledWith('p', 'content_library', expect.objectContaining({ allowFallback: false }));
});

it('默认选用的模型或供应商变化会更新缓存标识', () => {
  expect(contentModelRouteIdentity()).toEqual(['primary', 'm1']);
  route.getModelConfigs.mockReturnValueOnce({ primary: { quality: 'replacement' }, fallback: { quality: 'm2' } });
  expect(contentModelRouteIdentity()).toEqual(['primary', 'replacement']);
  route.getAvailableProviders.mockReturnValueOnce(['fallback']);
  expect(contentModelRouteIdentity()).toEqual(['fallback', 'm2']);
});
