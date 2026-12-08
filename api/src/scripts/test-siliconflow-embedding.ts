#!/usr/bin/env node
// ============================================
// v6.2 Assets AI 批量处理 - SiliconFlow Embedding 测试脚本
// ============================================

import { EmbeddingService } from '../services/assets-ai/embedding.js';
import * as dotenv from 'dotenv';

dotenv.config();

async function testSiliconFlowEmbedding() {
  console.log('🧪 Testing SiliconFlow Embedding\n');
  console.log('=' .repeat(60));

  // 1. 检查环境变量
  console.log('\n📋 1. Environment Variables Check:');
  const envVars = {
    'SILICONFLOW_API_KEY': process.env.SILICONFLOW_API_KEY,
    'embedding_model': process.env.embedding_model,
  };

  let allConfigPresent = true;
  for (const [key, value] of Object.entries(envVars)) {
    const displayValue = value ? 'configured' : 'not configured';
    console.log(`   ${key}: ${displayValue}`);
    if (!value) allConfigPresent = false;
  }

  if (!allConfigPresent) {
    console.error('\n❌ Missing required environment variables!');
    console.log('\nPlease set the following in your .env file:');
    console.log('  SILICONFLOW_API_KEY=sk-your-api-key');
    console.log('  embedding_model=netease-youdao/bce-embedding-base_v1');
    process.exit(1);
  }

  // 2. 测试 Embedding Service 自动检测
  console.log('\n🔍 2. Testing Embedding Service Provider Detection:');

  // 临时清除其他提供商的配置，强制使用 SiliconFlow
  const originalOpenAIKey = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;

  const embeddingService = new EmbeddingService();
  const config = embeddingService.getConfig();

  console.log(`   Detected provider: ${config.provider}`);
  console.log(`   Model: ${config.model}`);
  console.log(`   Dimensions: ${config.dimensions}`);
  console.log(`   API Endpoint: ${config.apiEndpoint || 'N/A'}`);

  if (config.provider !== 'siliconflow') {
    console.error(`   ❌ Expected provider 'siliconflow', got '${config.provider}'`);
    // 恢复环境变量
    process.env.OPENAI_API_KEY = originalOpenAIKey;
    process.exit(1);
  }
  console.log(`   ✅ Provider correctly detected as 'siliconflow'`);

  // 3. 测试 SiliconFlow API 连接
  console.log('\n📡 3. Testing SiliconFlow API Connection:');

  try {
    const testText = 'Hello, this is a test message for SiliconFlow Embedding API.';
    console.log(`   Sending test request...`);

    const startTime = Date.now();
    const embedding = await embeddingService.embed(testText);
    const duration = Date.now() - startTime;

    console.log(`   ✅ Connection successful!`);
    console.log(`   📊 Dimensions: ${embedding.length}`);
    console.log(`   ⏱️  Time: ${duration}ms`);
    console.log(`   🔢 First 10 values: [${embedding.slice(0, 10).map((v: number) => v.toFixed(6)).join(', ')}]`);
    console.log(`   📈 Vector magnitude: ${Math.sqrt(embedding.reduce((sum: number, v: number) => sum + v * v, 0)).toFixed(4)}`);
  } catch (error) {
    console.error(`   ❌ Connection failed:`, (error as Error).message);
    process.env.OPENAI_API_KEY = originalOpenAIKey;
    process.exit(1);
  }

  // 4. 测试中文文本 Embedding
  console.log('\n🇨🇳 4. Testing Chinese Text Embedding:');

  const chineseTexts = [
    '人工智能技术在金融行业的应用',
    '房地产市场2024年趋势分析报告',
    '新能源汽车产业链深度研究',
    '半导体芯片国产替代进程',
    '医药生物创新药研发进展',
  ];

  for (const text of chineseTexts) {
    console.log(`\n   Input: "${text.slice(0, 30)}${text.length > 30 ? '...' : ''}"`);

    try {
      const startTime = Date.now();
      const embedding = await embeddingService.embed(text);
      const duration = Date.now() - startTime;

      console.log(`   ✅ Success!`);
      console.log(`   📊 Dimensions: ${embedding.length}`);
      console.log(`   ⏱️  Time: ${duration}ms`);
      console.log(`   🔢 First 5 values: [${embedding.slice(0, 5).map((v: number) => v.toFixed(6)).join(', ')}]`);
    } catch (error) {
      console.error(`   ❌ Failed:`, (error as Error).message);
    }
  }

  // 5. 测试语义相似度
  console.log('\n🔗 5. Testing Semantic Similarity:');

  const similarPairs = [
    ['人工智能和机器学习技术', 'AI 和深度学习算法研究'],
    ['房地产市场分析', '楼市趋势研究报告'],
    ['新能源汽车', '电动汽车产业链'],
  ];

  const differentPairs = [
    ['人工智能和机器学习技术', '房地产投资信托基金分析'],
    ['新能源汽车', '医药生物创新药'],
  ];

  // 计算余弦相似度
  const cosineSimilarity = (a: number[], b: number[]) => {
    const dot = a.reduce((sum, v, i) => sum + v * b[i], 0);
    const magA = Math.sqrt(a.reduce((sum, v) => sum + v * v, 0));
    const magB = Math.sqrt(b.reduce((sum, v) => sum + v * v, 0));
    return dot / (magA * magB);
  };

  console.log('\n   Similar text pairs:');
  for (const [text1, text2] of similarPairs) {
    try {
      const emb1 = await embeddingService.embed(text1);
      const emb2 = await embeddingService.embed(text2);
      const similarity = cosineSimilarity(emb1, emb2);
      console.log(`   "${text1.slice(0, 15)}..." <-> "${text2.slice(0, 15)}...": ${similarity.toFixed(4)}`);
    } catch (error) {
      console.error(`   ❌ Failed:`, (error as Error).message);
    }
  }

  console.log('\n   Different text pairs:');
  for (const [text1, text2] of differentPairs) {
    try {
      const emb1 = await embeddingService.embed(text1);
      const emb2 = await embeddingService.embed(text2);
      const similarity = cosineSimilarity(emb1, emb2);
      console.log(`   "${text1.slice(0, 15)}..." <-> "${text2.slice(0, 15)}...": ${similarity.toFixed(4)}`);
    } catch (error) {
      console.error(`   ❌ Failed:`, (error as Error).message);
    }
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

    // 验证批量结果的一致性
    const allSameDimension = batchEmbeddings.every(e => e.length === batchEmbeddings[0]?.length);
    console.log(`   ✅ All embeddings have consistent dimensions: ${allSameDimension}`);
  } catch (error) {
    console.error(`   ❌ Batch embedding failed:`, (error as Error).message);
  }

  // 7. 测试不同模型的兼容性（如果配置了）
  console.log('\n🔧 7. Testing Model Compatibility:');

  const testModels = [
    process.env.embedding_model || 'netease-youdao/bce-embedding-base_v1',
  ];

  for (const model of testModels) {
    console.log(`\n   Testing model: ${model}`);
    try {
      const customService = new EmbeddingService({
        provider: 'siliconflow',
        model: model,
        apiKey: process.env.SILICONFLOW_API_KEY,
      });

      const testText = '这是一个测试文本。';
      const startTime = Date.now();
      const embedding = await customService.embed(testText);
      const duration = Date.now() - startTime;

      console.log(`   ✅ Model ${model} works!`);
      console.log(`   📊 Output dimensions: ${embedding.length}`);
      console.log(`   ⏱️  Response time: ${duration}ms`);
    } catch (error) {
      console.error(`   ❌ Model ${model} failed:`, (error as Error).message);
    }
  }

  // 恢复环境变量
  process.env.OPENAI_API_KEY = originalOpenAIKey;

  console.log('\n' + '='.repeat(60));
  console.log('✅ SiliconFlow Embedding test completed!');
  console.log('\nRecommendations:');
  console.log('- SiliconFlow provides high-quality Chinese embeddings');
  console.log('- Recommended models: netease-youdao/bce-embedding-base_v1, BAAI/bge-large-zh-v1.5');
  console.log('- Batch processing is supported and more efficient');

  process.exit(0);
}

testSiliconFlowEmbedding().catch(error => {
  console.error('❌ Test failed with error:', error);
  process.exit(1);
});
