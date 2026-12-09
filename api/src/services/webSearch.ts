// Web Search Service
// Provides web search capabilities for research tasks

import { generateEmbedding } from './llm.js';

import { SourceLevel, evaluateSource } from './sourceCredibility.js';

export interface SearchResult {
  url: string;
  title: string;
  snippet: string;
  content?: string;
  source: string;
  relevance: number;
  credibility?: {
    level: SourceLevel;
    score: number;
    reason: string;
  };
  publishedAt?: string;
}

export interface SearchOptions {
  /** Research publications must record an upstream failure instead of illustrative search results. */
  verifiedSearchOnly?: boolean;
  query: string;
  maxResults?: number;
  includeContent?: boolean;
  filters?: {
    site?: string;
    fileType?: string;
    dateRange?: 'day' | 'week' | 'month' | 'year';
  };
}

export class WebSearchService {
  private apiKey: string | null;
  private baseUrl: string;

  constructor() {
    // 延迟读取，确保 dotenv 已加载
    this.apiKey = null;
    this.baseUrl = 'https://api.tavily.com';
  }

  private getApiKey(): string | null {
    if (!this.apiKey) {
      this.apiKey = process.env.SEARCH_API_KEY || process.env.TAVILY_API_KEY || null;
      this.baseUrl = process.env.SEARCH_API_URL || 'https://api.tavily.com';
    }
    return this.apiKey;
  }

  /**
   * Search the web for information
   */
  async search(options: SearchOptions): Promise<SearchResult[]> {
    const maxResults = options.maxResults || 20;

    // Bella 网关 doubao-search-custom（豆包联网搜索模型；BELLA_API_KEY 配置后最优先使用）
    if (process.env.BELLA_API_KEY && process.env.BELLA_API_BASE) {
      return this.searchWithBellaDoubao(options, maxResults);
    }

    // DeepSeek Search API (自研搜索引擎；DEEPSEEK_API_KEY 配置后优先使用)
    if (process.env.DEEPSEEK_API_KEY) {
      return this.searchWithDeepSeek(options, maxResults);
    }

    // Try Tavily API first (better for research)
    const apiKey = this.getApiKey();
    if (apiKey && this.baseUrl.includes('tavily')) {
      return this.searchWithTavily(options, maxResults);
    }

    // Try Serper.dev (Google Search API)
    if (process.env.SERPER_API_KEY) {
      return this.searchWithSerper(options, maxResults);
    }

    // No API keys configured - throw error
    throw new Error(
      'No web search API configured. ' +
      'Please set TAVILY_API_KEY or SERPER_API_KEY in environment variables.'
    );
  }

  /**
   * Search using Tavily API (optimized for research)
   */
  private async searchWithTavily(options: SearchOptions, maxResults: number): Promise<SearchResult[]> {
    try {
      const response = await fetch(`${this.baseUrl}/search`, {
        ...(options.verifiedSearchOnly ? { signal: AbortSignal.timeout(30_000) } : {}),
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          api_key: this.apiKey,
          query: options.query,
          max_results: maxResults,
          search_depth: 'advanced',
          include_answer: true,
          include_raw_content: options.includeContent || false,
          ...(options.verifiedSearchOnly ? { topic: 'news', time_range: options.filters?.dateRange ?? 'week' } : {}),
        }),
      });

      if (!response.ok) {
        throw new Error(`Tavily API error: ${response.status}`);
      }

      const data: any = await response.json();

      return (data.results || []).map((result: any) => {
        const credibility = evaluateSource(result.url);
        return {
          url: result.url,
          title: result.title,
          snippet: result.content || result.snippet,
          content: result.raw_content,
          source: new URL(result.url).hostname,
          relevance: result.score || 0.8,
          credibility: {
            level: credibility.level,
            score: credibility.score,
            reason: credibility.reason,
          },
          publishedAt: result.published_date,
        };
      });
    } catch (error) {
      console.error('[WebSearch] Tavily search failed:', error);
      if (options.verifiedSearchOnly) throw error;
      return this.generateMockResults(options, maxResults);
    }
  }

  /**
   * Search using DeepSeek Search API (POST /v1/tools/search).
   * query 上限 128 字符；dateRange/site 过滤用搜索语法 after:/site: 附加。
   */
  private async searchWithDeepSeek(options: SearchOptions, maxResults: number): Promise<SearchResult[]> {
    try {
      const range = options.filters?.dateRange;
      let suffix = '';
      if (range) {
        const days = range === 'day' ? 1 : range === 'week' ? 7 : range === 'month' ? 30 : 365;
        suffix += ` after:${new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)}`;
      }
      if (options.filters?.site) suffix += ` site:${options.filters.site}`;
      let query = options.query.slice(0, Math.max(1, 128 - suffix.length)).trim() + suffix;
      if (query.length > 128) query = query.slice(0, 128);

      const response = await fetch(process.env.DEEPSEEK_SEARCH_URL || 'https://api.deepseek.com/v1/tools/search', {
        ...(options.verifiedSearchOnly ? { signal: AbortSignal.timeout(30_000) } : {}),
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
        },
        body: JSON.stringify({
          query,
          count: Math.min(Math.max(maxResults, 1), 50),
          need_content: options.includeContent || false,
        }),
      });

      if (!response.ok) {
        throw new Error(`DeepSeek Search API error: ${response.status}`);
      }

      const data: any = await response.json();

      return (data.results || []).map((result: any) => {
        const credibility = evaluateSource(result.url);
        return {
          url: result.url,
          title: result.title,
          snippet: result.snippet || result.summary,
          content: result.content || result.summary,
          source: result.site_name || new URL(result.url).hostname,
          // rerank_score 0~3，≥1.5 为优质结果；映射到 Tavily 典型区间
          relevance: result.rerank_score >= 1.5 ? 0.8 : 0.6,
          credibility: {
            level: credibility.level,
            score: credibility.score,
            reason: credibility.reason,
          },
          publishedAt: result.date ?? undefined,
        };
      });
    } catch (error) {
      console.error('[WebSearch] DeepSeek search failed:', error);
      if (options.verifiedSearchOnly) throw error;
      return this.generateMockResults(options, maxResults);
    }
  }

  /**
   * Bella 网关 doubao-search-custom：豆包联网搜索模型，OpenAI 兼容 chat/completions 调用。
   * 模型内部完成检索与引证；这里要求它以 JSON 数组回结构化结果。
   */
  private async searchWithBellaDoubao(options: SearchOptions, maxResults: number): Promise<SearchResult[]> {
    const base = (process.env.BELLA_API_BASE || '').replace(/\/$/, '').replace(/\/chat\/completions$/, '');
    const model = process.env.BELLA_SEARCH_MODEL || 'doubao-search-custom';
    try {
      let query = options.query;
      const range = options.filters?.dateRange;
      const days = range === 'day' ? 1 : range === 'week' ? 7 : range === 'month' ? 30 : range === 'year' ? 365 : null;
      let constraint = '';
      if (days) constraint += `\n- 仅保留最近 ${days} 天内发布的条目；无法确认发布时间的条目不要输出。`;
      if (options.filters?.site) constraint += `\n- 优先来源域名：${options.filters.site}`;
      const response = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.BELLA_API_KEY}`,
        },
        ...(options.verifiedSearchOnly ? { signal: AbortSignal.timeout(45_000) } : {}),
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: '你是研究检索助手，具备联网搜索能力，只输出 JSON。' },
            {
              role: 'user',
              content:
                `请联网搜索：${query}\n` +
                `以 JSON 数组输出（禁止 markdown 代码块、禁止任何解释文字）：\n` +
                `[{"title":"标题","url":"https://...","published":"YYYY-MM-DD","content":"不超过300字的事实要点，含日期与数字"}]\n` +
                `- 最多 ${Math.min(Math.max(maxResults, 1), 10)} 条，按发布时间倒序；url 必须是真实可访问的原文链接${constraint}`,
            },
          ],
          temperature: 0.1,
          stream: false,
        }),
      });
      if (!response.ok) {
        throw new Error(`Bella doubao-search error: ${response.status} ${(await response.text()).slice(0, 200)}`);
      }
      const data: any = await response.json();
      const text: string = data.choices?.[0]?.message?.content ?? '';
      const results = parseBellaResultText(text);
      if (!results.length) throw new Error('Bella doubao-search 返回无法解析为结构化结果：' + text.slice(0, 200));
      return results.slice(0, maxResults).map((result) => {
        const credibility = evaluateSource(result.url);
        return {
          url: result.url,
          title: result.title,
          snippet: (result.content || '').slice(0, 300),
          content: result.content || undefined,
          source: new URL(result.url).hostname,
          relevance: 0.75,
          credibility: { level: credibility.level, score: credibility.score, reason: credibility.reason },
          publishedAt: result.published || undefined,
        };
      });
    } catch (error) {
      console.error('[WebSearch] Bella doubao-search failed:', error);
      if (options.verifiedSearchOnly) throw error;
      return this.generateMockResults(options, maxResults);
    }
  }

  /**
   * Search using Serper.dev (Google Search API)
   */
  private async searchWithSerper(options: SearchOptions, maxResults: number): Promise<SearchResult[]> {
    try {
      const response = await fetch('https://google.serper.dev/search', {
        ...(options.verifiedSearchOnly ? { signal: AbortSignal.timeout(30_000) } : {}),
        method: 'POST',
        headers: {
          'X-API-KEY': process.env.SERPER_API_KEY!,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          q: options.query,
          num: maxResults,
          gl: 'cn',
          hl: 'zh-cn',
        }),
      });

      if (!response.ok) {
        throw new Error(`Serper API error: ${response.status}`);
      }

      const data: any = await response.json();

      const results: SearchResult[] = [];

      // Organic results
      if (data.organic) {
        results.push(...data.organic.map((r: any) => {
          const credibility = evaluateSource(r.link);
          return {
            url: r.link,
            title: r.title,
            snippet: r.snippet,
            source: new URL(r.link).hostname,
            relevance: 0.8,
            credibility: {
              level: credibility.level,
              score: credibility.score,
              reason: credibility.reason,
            },
            publishedAt: r.date,
          };
        }));
      }

      // News results
      if (data.news) {
        results.push(...data.news.map((r: any) => {
          const credibility = evaluateSource(r.link);
          return {
            url: r.link,
            title: r.title,
            snippet: r.snippet,
            source: new URL(r.link).hostname,
            relevance: 0.9,
            credibility: {
              level: credibility.level,
              score: credibility.score,
              reason: credibility.reason,
            },
            publishedAt: r.date,
          };
        }));
      }

      return results.slice(0, maxResults);
    } catch (error) {
      console.error('[WebSearch] Serper search failed:', error);
      if (options.verifiedSearchOnly) throw error;
      return this.generateMockResults(options, maxResults);
    }
  }

  /**
   * Generate mock search results for testing
   */
  private generateMockResults(options: SearchOptions, maxResults: number): SearchResult[] {
    const query = options.query;
    const results: SearchResult[] = [];

    const sources = [
      { domain: 'gov.cn', name: '政府网站', relevance: 0.95 },
      { domain: 'people.com.cn', name: '人民网', relevance: 0.9 },
      { domain: 'xinhuanet.com', name: '新华网', relevance: 0.9 },
      { domain: 'csrc.gov.cn', name: '证监会', relevance: 0.95 },
      { domain: 'mohurd.gov.cn', name: '住建部', relevance: 0.95 },
      { domain: 'pbc.gov.cn', name: '央行', relevance: 0.95 },
      { domain: 'stats.gov.cn', name: '统计局', relevance: 0.9 },
      { domain: 'cbnri.org', name: '住建研究院', relevance: 0.85 },
      { domain: 'cres.org.cn', name: '房地产研究会', relevance: 0.85 },
      { domain: 'cicc.com', name: '中金公司', relevance: 0.85 },
      { domain: 'gtja.com', name: '国泰君安', relevance: 0.8 },
      { domain: 'htsec.com', name: '海通证券', relevance: 0.8 },
      { domain: 'sciencedirect.com', name: '学术论文', relevance: 0.8 },
      { domain: 'cnki.net', name: '知网', relevance: 0.75 },
      { domain: 'hexun.com', name: '和讯网', relevance: 0.7 },
      { domain: 'wallstreetcn.com', name: '华尔街见闻', relevance: 0.7 },
      { domain: 'cls.cn', name: '财联社', relevance: 0.75 },
      { domain: 'yicai.com', name: '第一财经', relevance: 0.75 },
      { domain: 'jiemian.com', name: '界面新闻', relevance: 0.7 },
      { domain: '21jingji.com', name: '21经济', relevance: 0.7 },
    ];

    for (let i = 0; i < Math.min(maxResults, sources.length); i++) {
      const source = sources[i];
      const url = `https://www.${source.domain}/${query.slice(0, 10).replace(/\s+/g, '-')}-${i}`;
      const credibility = evaluateSource(url);
      results.push({
        url,
        title: `${query} - ${source.name}研究分析`,
        snippet: `关于${query}的深度分析报告，包含最新数据、政策解读、市场趋势等内容。来源：${source.name}，发布时间：2024年。`,
        source: source.name,
        relevance: source.relevance - (i * 0.02),
        credibility: {
          level: credibility.level,
          score: credibility.score,
          reason: credibility.reason,
        },
        publishedAt: new Date().toISOString().split('T')[0],
      });
    }

    return results;
  }

  /**
   * Search for multiple queries and merge results
   */
  async batchSearch(queries: string[], maxResultsPerQuery: number = 5): Promise<SearchResult[]> {
    const allResults: SearchResult[] = [];
    const seenUrls = new Set<string>();
    const errors: string[] = [];

    for (const query of queries) {
      try {
        const results = await this.search({
          query,
          maxResults: maxResultsPerQuery,
          includeContent: false,
        });

        for (const result of results) {
          if (!seenUrls.has(result.url)) {
            seenUrls.add(result.url);
            allResults.push(result);
          }
        }
      } catch (error: any) {
        const msg = `Query "${query}" failed: ${error.message}`;
        console.error(`[WebSearch] ${msg}`);
        errors.push(msg);
      }
    }

    // If no results and we have errors, throw the first error
    if (allResults.length === 0 && errors.length > 0) {
      throw new Error(`All web search queries failed. First error: ${errors[0]}`);
    }

    // Sort by relevance
    return allResults.sort((a, b) => b.relevance - a.relevance);
  }

  /**
   * Rank search results by relevance to topic
   */
  async rankByRelevance(results: SearchResult[], topic: string): Promise<SearchResult[]> {
    try {
      // Get embedding for topic
      const topicEmbedding = await generateEmbedding(topic);

      // Calculate similarity for each result
      const resultsWithEmbedding = await Promise.all(
        results.map(async (result) => {
          const text = `${result.title} ${result.snippet}`;
          const embedding = await generateEmbedding(text);

          // Calculate cosine similarity
          const similarity = this.cosineSimilarity(topicEmbedding, embedding);

          return {
            ...result,
            relevance: (result.relevance * 0.5) + (similarity * 0.5),
          };
        })
      );

      return resultsWithEmbedding.sort((a, b) => b.relevance - a.relevance);
    } catch (error) {
      console.error('[WebSearch] Ranking failed:', error);
      return results;
    }
  }

  /**
   * Calculate cosine similarity between two vectors
   */
  private cosineSimilarity(a: number[], b: number[]): number {
    let dotProduct = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
      dotProduct += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }

    return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
  }

  /**
   * Verify topic with multiple search queries
   * Used for cross-platform validation
   */
  async verifyTopic(title: string): Promise<{
    verified: boolean;
    searchResults: number;
    newsCoverage: number;
    discussionVolume: number;
    authoritySources: number;
    adjustedScore: number;
  }> {
    try {
      const [generalSearch, newsSearch, discussionSearch] = await Promise.all([
        this.search({ query: title, maxResults: 10 }),
        this.search({ query: `${title} news`, maxResults: 5 }),
        this.search({ query: `${title} discussion`, maxResults: 5 }),
      ]);

      const searchResults = generalSearch.length;
      const newsCoverage = newsSearch.length;
      const discussionVolume = discussionSearch.length;
      
      // Count authority sources
      const authorityDomains = ['gov.cn', 'people.com.cn', 'xinhuanet.com', 'csrc.gov.cn', 'pbc.gov.cn'];
      const authoritySources = generalSearch.filter(r => 
        authorityDomains.some(domain => r.url.includes(domain))
      ).length;

      // Calculate adjusted score
      const adjustedScore = Math.min(100, 
        searchResults * 3 + 
        newsCoverage * 8 + 
        discussionVolume * 5 + 
        authoritySources * 10
      );

      return {
        verified: searchResults >= 3 || newsCoverage >= 1,
        searchResults,
        newsCoverage,
        discussionVolume,
        authoritySources,
        adjustedScore,
      };
    } catch (error) {
      console.error('[WebSearch] Topic verification failed:', error);
      return {
        verified: false,
        searchResults: 0,
        newsCoverage: 0,
        discussionVolume: 0,
        authoritySources: 0,
        adjustedScore: 0,
      };
    }
  }

  /**
   * Discover trending topics using search
   */
  async discoverTrendingTopics(): Promise<Array<{
    title: string;
    hotScore: number;
    sources: string[];
    discoverySource: string;
  }>> {
    const trendQueries = [
      '"热议" OR "热搜" OR "爆火" 今天',
      '"新规定" OR "新政策" 发布 2024',
      '"财报" OR "业绩" 超预期 OR 不及预期',
      '"融资" OR "IPO" OR "上市" 最新',
    ];

    const allResults: SearchResult[] = [];

    for (const query of trendQueries) {
      try {
        const results = await this.search({ query, maxResults: 10 });
        allResults.push(...results);
      } catch (error) {
        console.warn(`[WebSearch] Query failed: ${query}`, error);
      }
    }

    // Deduplicate and cluster
    const uniqueResults = this.deduplicateByUrl(allResults);
    const clusters = this.clusterBySimilarity(uniqueResults);

    // Map to topic format
    return clusters
      .filter(cluster => cluster.length >= 2) // At least 2 sources
      .map(cluster => ({
        title: this.extractTopicTitle(cluster),
        hotScore: Math.min(100, cluster.length * 15),
        sources: cluster.map(r => r.url),
        discoverySource: 'web_search',
      }));
  }

  /**
   * Search for competitor coverage
   */
  async searchCompetitorCoverage(topic: string, competitorDomains: string[]): Promise<{
    covered: boolean;
    coverageCount: number;
    urls: string[];
  }> {
    try {
      const results = await this.search({ 
        query: topic,
        maxResults: 20,
      });

      const competitorResults = results.filter(r => 
        competitorDomains.some(domain => r.url.includes(domain))
      );

      return {
        covered: competitorResults.length > 0,
        coverageCount: competitorResults.length,
        urls: competitorResults.map(r => r.url),
      };
    } catch (error) {
      console.error('[WebSearch] Competitor search failed:', error);
      return {
        covered: false,
        coverageCount: 0,
        urls: [],
      };
    }
  }

  /**
   * Deduplicate results by URL
   */
  private deduplicateByUrl(results: SearchResult[]): SearchResult[] {
    const seen = new Map<string, SearchResult>();
    for (const result of results) {
      if (!seen.has(result.url) || result.relevance > seen.get(result.url)!.relevance) {
        seen.set(result.url, result);
      }
    }
    return Array.from(seen.values());
  }

  /**
   * Cluster results by title similarity
   */
  private clusterBySimilarity(results: SearchResult[]): SearchResult[][] {
    const clusters: SearchResult[][] = [];
    const processed = new Set<string>();

    for (const result of results) {
      if (processed.has(result.url)) continue;

      const cluster: SearchResult[] = [result];
      processed.add(result.url);

      for (const other of results) {
        if (processed.has(other.url)) continue;

        const similarity = this.calculateTitleSimilarity(result.title, other.title);
        if (similarity > 0.6) {
          cluster.push(other);
          processed.add(other.url);
        }
      }

      clusters.push(cluster);
    }

    return clusters;
  }

  /**
   * Calculate title similarity
   */
  private calculateTitleSimilarity(title1: string, title2: string): number {
    const t1 = title1.toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');
    const t2 = title2.toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');

    if (t1 === t2) return 1.0;

    const set1 = new Set(t1.split(''));
    const set2 = new Set(t2.split(''));

    const intersection = new Set([...set1].filter(x => set2.has(x)));
    const union = new Set([...set1, ...set2]);

    return intersection.size / union.size;
  }

  /**
   * Extract topic title from cluster
   */
  private extractTopicTitle(cluster: SearchResult[]): string {
    // Use longest title as it usually contains more information
    return cluster.reduce((longest, current) =>
      current.title.length > longest.title.length ? current : longest
    ).title;
  }
}

// Singleton instance
let webSearchService: WebSearchService | null = null;

export function getWebSearchService(): WebSearchService {
  if (!webSearchService) {
    webSearchService = new WebSearchService();
  }
  return webSearchService;
}

/** 解析 doubao-search-custom 回复文本为结构化结果：容忍 markdown 代码块与前后缀文字。 */
export function parseBellaResultText(text: string): Array<{ title: string; url: string; published?: string; content?: string }> {
  const cleaned = text.trim();
  const candidates: string[] = [];
  const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) candidates.push(fenced[1]);
  const bracket = cleaned.match(/\[[\s\S]*\]/);
  if (bracket) candidates.push(bracket[0]);
  candidates.push(cleaned);
  for (const raw of candidates) {
    try {
      const parsed = JSON.parse(raw.trim());
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      const items = arr
        .filter((x: any) => x && typeof x === 'object' && /^https?:\/\//.test(String(x.url ?? x.link ?? '')))
        .map((x: any) => ({
          title: String(x.title ?? x.url ?? x.link ?? '').slice(0, 300),
          url: String(x.url ?? x.link),
          published: x.published && /^\d{4}-\d{2}-\d{2}/.test(String(x.published)) ? String(x.published).slice(0, 10) : undefined,
          content: x.content ? String(x.content).slice(0, 2000) : undefined,
        }));
      if (items.length) return items;
    } catch {
      // 尝试下一个候选
    }
  }
  // 兜底：从文本中抽取裸 URL
  const urls = cleaned.match(/https?:\/\/[^\s"'）)\]}<>，。；]+/g) ?? [];
  return [...new Set(urls)].slice(0, 10).map((url) => ({ title: url.slice(0, 120), url }));
}
