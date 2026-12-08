#!/usr/bin/env node
// ============================================
// v6.2 Assets AI 批量处理 - 文件解析测试脚本
// ============================================

import { FileParserService, FileTypeDetector } from '../services/assets-ai/fileParser.js';
import { documentChunkingService } from '../services/assets-ai/chunking.js';

async function testFileParser() {
  console.log('🧪 Testing File Parser Service\n');

  const parser = new FileParserService();

  // 测试文件类型检测
  console.log('1. Testing FileTypeDetector:');
  const testFiles = [
    'document.pdf',
    'report.docx',
    'notes.txt',
    'readme.md',
    'image.png',
    'photo.jpg',
    'scan.webp',
  ];

  for (const file of testFiles) {
    const mimeType = FileTypeDetector.getMimeType(file);
    const isSupported = FileTypeDetector.isSupported(file);
    const isImage = FileTypeDetector.isImage(file);
    const isDocument = FileTypeDetector.isDocument(file);
    console.log(`   ${file}: ${mimeType || 'unknown'} | supported=${isSupported} | image=${isImage} | doc=${isDocument}`);
  }

  // 测试 PDF 解析（如果存在测试文件）
  console.log('\n2. Testing PDF parsing:');
  const testPdfPath = process.argv[2];

  if (testPdfPath) {
    console.log(`   Parsing: ${testPdfPath}`);
    const result = await parser.parseFile(testPdfPath);

    if (result.success) {
      console.log('   ✅ Parse successful');
      console.log(`   📄 Title present: ${Boolean(result.document.title)}`);
      console.log(`   📊 Pages: ${result.metadata.pageCount || 'N/A'}`);
      console.log(`   📝 Words: ${result.metadata.wordCount}`);
      console.log(`   📚 Chapters: ${result.document.chapters.length}`);
      console.log(`   ⏱️  Time: ${result.metadata.parseTimeMs}ms`);

      if (result.document.abstract) {
        console.log(`   📋 Abstract length: ${result.document.abstract.length}`);
      }

      // 测试文档分块
      console.log('\n3. Testing document chunking:');
      const chunks = documentChunkingService.chunkDocument(result.document);
      console.log(`   Generated ${chunks.length} chunks`);

      // 显示前3个分块
      chunks.slice(0, 3).forEach((chunk, i) => {
        console.log(`   [${i}] type=${chunk.type}, priority=${chunk.priority}, chars=${chunk.text.length}`);
      });
    } else {
      console.log('   ❌ Parse failed:', result.error);
    }
  } else {
    console.log('   ⏭️  Skipped (provide a PDF path as argument)');
  }

  // 清理资源
  await parser.terminate();

  console.log('\n✅ Test completed');
  process.exit(0);
}

testFileParser().catch(error => {
  console.error('❌ Test failed:', error);
  process.exit(1);
});
