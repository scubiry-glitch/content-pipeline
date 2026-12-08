#!/usr/bin/env node
// ============================================
// v6.2 Assets AI 批量处理 - Dashboard LLM Embedding 测试脚本
// ============================================

import { DashboardLlmSdk } from '../libs/dashboard-llm-sdk/src/index.js';
import { EmbeddingService } from '../services/assets-ai/embedding.js';
import * as dotenv from 'dotenv';

dotenv.config();

async function testDashboardLLMEmbedding() {
  console.log('🧪 Testing Dashboard LLM Embedding\n');
  console.log('=' .repeat(60));

  // 1. 检查环境变量
  console.log('\n📋 1. Environment Variables Check:');

  // Dashboard LLM 支持多种 token 来源
  const effectiveToken = process.env.LLM_API_TOKEN || process.env.KIMI_API_KEY;

  const envVars = {
    'LLM_API_TOKEN': process.env.LLM_API_TOKEN,
    'KIMI_API_KEY (fallback)': process.env.KIMI_API_KEY,
    'Effective Token': effectiveToken,
    'DASHBOARD_LLM_MODEL': process.env.DASHBOARD_LLM_MODEL,
    'LLM_API_BASE_URL': process.env.LLM_API_BASE_URL,
  };

  for (const [key, value] of Object.entries(envVars)) {
    const status = value ? 'configured' : 'not configured';
    console.log(`   ${key}: ${status}`);
  }

  if (!effectiveToken || !process.env.DASHBOARD_LLM_MODEL) {
    console.error('\n❌ Missing required environment variables!');
    console.log('\nPlease set one of the following in your .env file:');
    console.log('  LLM_API_TOKEN=your_token_here');
    console.log('  OR');
    console.log('  KIMI_API_KEY=your_kimi_api_key');
    console.log('  DASHBOARD_LLM_MODEL=k2p5');
    process.exit(1);
  }

  // 2. 测试 Dashboard LLM SDK 连接
  console.log('\n📡 2. Testing Dashboard LLM Connection:');

  const tokenForSdk = process.env.LLM_API_TOKEN || process.env.KIMI_API_KEY || '';
  const sdk = new DashboardLlmSdk({
    baseUrl: process.env.LLM_API_BASE_URL,
    token: tokenForSdk,
    defaultModel: process.env.DASHBOARD_LLM_MODEL,
  });

  try {
    const testPrompt = 'Hello, this is a test message. Please respond with "OK".';
    console.log(`   Sending test prompt: "${testPrompt}"`);

    const result = await sdk.chat({
      prompt: testPrompt,
      maxTokens: 100,
    });

    console.log(`   ✅ Connection successful!`);
    console.log(`   📊 Model: ${result.model}`);
    console.log(`   📝 Response: ${result.reply.slice(0, 100)}${result.reply.length > 100 ? '...' : ''}`);
  } catch (error) {
    console.error(`   ❌ Connection failed:`, (error as Error).message);
    process.exit(1);
  }

  // 3. 测试 Embedding Service 自动检测
  console.log('\n🔍 3. Testing Embedding Service Provider Detection:');

  // 临时清除其他提供商的配置，强制使用 Dashboard LLM
  const originalOpenAIKey = process.env.OPENAI_API_KEY;
  const originalSiliconFlowKey = process.env.SILICONFLOW_API_KEY;
  const originalEmbeddingModel = process.env.embedding_model;

  delete process.env.OPENAI_API_KEY;
  delete process.env.SILICONFLOW_API_KEY;
  delete process.env.embedding_model;

  const embeddingService = new EmbeddingService();
  const config = embeddingService.getConfig();

  console.log(`   Detected provider: ${config.provider}`);
  console.log(`   Model: ${config.model}`);
  console.log(`   Dimensions: ${config.dimensions}`);
  console.log(`   API Endpoint: ${config.apiEndpoint || 'N/A'}`);

  if (config.provider !== 'dashboard-llm') {
    console.error(`   ❌ Expected provider 'dashboard-llm', got '${config.provider}'`);
    // 恢复环境变量
    process.env.OPENAI_API_KEY = originalOpenAIKey;
    process.env.SILICONFLOW_API_KEY = originalSiliconFlowKey;
    process.env.embedding_model = originalEmbeddingModel;
    process.exit(1);
  }
  console.log(`   ✅ Provider correctly detected as 'dashboard-llm'`);

  // 4. 测试生成 Embedding
  console.log('\n📐 4. Testing Embedding Generation:');

  const testTexts = [
    '人工智能技术在金融行业的应用',
    '房地产市场2024年趋势分析报告',
    '新能源汽车产业链深度研究',
  ];

  for (const text of testTexts) {
    console.log(`\n   Input: "${text.slice(0, 40)}${text.length > 40 ? '...' : ''}"`);

    try {
      const startTime = Date.now();
      const embedding = await embeddingService.embed(text);
      const duration = Date.now() - startTime;

      console.log(`   ✅ Success!`);
      console.log(`   📊 Dimensions: ${embedding.length}`);
      console.log(`   ⏱️  Time: ${duration}ms`);
      console.log(`   🔢 First 5 values: [${embedding.slice(0, 5).map(v => v.toFixed(4)).join(', ')}]`);
      console.log(`   📈 Vector magnitude: ${Math.sqrt(embedding.reduce((sum, v) => sum + v * v, 0)).toFixed(4)}`);

      // 验证向量是否有效（不全为0，且有合理范围）
      const nonZeroCount = embedding.filter(v => Math.abs(v) > 0.001).length;
      const maxValue = Math.max(...embedding.map(Math.abs));

      if (nonZeroCount < embedding.length * 0.1) {
        console.warn(`   ⚠️  Warning: Vector is too sparse (${nonZeroCount}/${embedding.length} non-zero)`);
      }
      if (maxValue < 0.01) {
        console.warn(`   ⚠️  Warning: Vector values are too small (max: ${maxValue})`);
      }
    } catch (error) {
      console.error(`   ❌ Failed:`, (error as Error).message);
    }
  }

  // 5. 测试语义相似度
  console.log('\n🔗 5. Testing Semantic Similarity:');

  const similarTexts = [
    '人工智能和机器学习技术',
    'AI 和机器学习算法研究',
  ];
  const differentText = '房地产投资信托基金分析';

  try {
    const embedding1 = await embeddingService.embed(similarTexts[0]);
    const embedding2 = await embeddingService.embed(similarTexts[1]);
    const embedding3 = await embeddingService.embed(differentText);

    // 计算余弦相似度
    const cosineSimilarity = (a: number[], b: number[]) => {
      const dot = a.reduce((sum, v, i) => sum + v * b[i], 0);
      const magA = Math.sqrt(a.reduce((sum, v) => sum + v * v, 0));
      const magB = Math.sqrt(b.reduce((sum, v) => sum + v * v, 0));
      return dot / (magA * magB);
    };

    const sim12 = cosineSimilarity(embedding1, embedding2);
    const sim13 = cosineSimilarity(embedding1, embedding3);

    console.log(`   Similar texts similarity: ${sim12.toFixed(4)}`);
    console.log(`   Different texts similarity: ${sim13.toFixed(4)}`);

    if (sim12 > sim13) {
      console.log(`   ✅ Similarity logic is correct!`);
    } else {
      console.warn(`   ⚠️  Similarity logic might be inverted`);
    }
  } catch (error) {
    console.error(`   ❌ Similarity test failed:`, (error as Error).message);
  }

  // 6. 测试批量 Embedding
  console.log('\n📦 6. Testing Batch Embedding:');

  const batchTexts = [
    '测试文本1: 人工智能发展',
    '测试文本2: 房地产市场分析',
    '测试文本3: 新能源投资机会',
    '测试文本4: 半导体行业研究',
    '测试文本5: 消费品牌策略',
  ];

  try {
    const startTime = Date.now();
    const batchEmbeddings = await embeddingService.embedBatch(batchTexts);
    const duration = Date.now() - startTime;

    console.log(`   ✅ Batch processing successful!`);
    console.log(`   📦 Processed ${batchEmbeddings.length} texts`);
    console.log(`   ⏱️  Total time: ${duration}ms`);
    console.log(`   📊 Average time per text: ${(duration / batchTexts.length).toFixed(0)}ms`);
    console.log(`   📐 All embeddings dimension: ${batchEmbeddings[0]?.length}`);
  } catch (error) {
    console.error(`   ❌ Batch embedding failed:`, (error as Error).message);
  }

  // 恢复环境变量
  process.env.OPENAI_API_KEY = originalOpenAIKey;
  process.env.SILICONFLOW_API_KEY = originalSiliconFlowKey;
  process.env.embedding_model = originalEmbeddingModel;

  console.log('\n' + '='.repeat(60));
  console.log('✅ Dashboard LLM Embedding test completed!');
  console.log('\nNotes:');
  console.log('- Dashboard LLM uses LLM-based semantic extraction for embedding generation');
  console.log('- The quality depends on the LLM\'s ability to understand text semantics');
  console.log('- For production use, consider using SiliconFlow or OpenAI for better performance');

  process.exit(0);
}

testDashboardLLMEmbedding().catch(error => {
  console.error('❌ Test failed with error:', error);
  process.exit(1);
});
