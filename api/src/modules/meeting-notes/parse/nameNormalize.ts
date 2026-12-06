// parse/nameNormalize.ts — 人名归一 / 解析 / 相似度的纯函数层（无 IO）
//
// 分层约定：
//   normalizeName  : 展示层安全的清洗（NFKC、去括号注释、去零宽、CJK 内空格），结果可当 canonical 落库
//   matchKey       : 匹配键（normalizeName + 英文小写），只用于比较，不落库
//   parseNameExpression : 识别「说话人N」占位 / 复合名「A、B」/「名字/角色」
//   stripHonorific : 剥称谓（王总/老王/田一总/一帆总），只用于 L2 匹配，不改变精确匹配
//   pinyinKey / fuzzyPinyinKey / editDistance : 同音 / 近音 / 字形相近（ASR 纠错）
import { pinyin } from 'pinyin-pro';

const CJK = /[㐀-鿿豈-﫿]/;
const CJK_ONLY = /^[㐀-鿿豈-﫿]+$/;
const EDGE_PUNCT = `\\s@"'“”‘’「」『』:：,，。;；、·\\-—_`;
const EDGE_RE = new RegExp(`^[${EDGE_PUNCT}]+|[${EDGE_PUNCT}]+$`, 'g');

/**
 * 选择性 NFKC：只折叠康熙部首(⼈→人)、兼容汉字、全角字母数字与全角空格；
 * 中文标点（，：；）保持原样，避免展示名被改成半角标点。完整 NFKC 只用于 matchKey。
 */
function foldCompat(s: string): string {
  return s.replace(/[\u2E80-\u2FDF\uF900-\uFAFF\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A\u3000\uFF08\uFF09]/g, (c) => c.normalize('NFKC'));
}

export function normalizeName(raw: string): string {
  if (!raw) return '';
  return foldCompat(String(raw))
    .replace(/[​-‍⁠﻿]/g, '')
    .replace(/[（(【\[].*?[)）】\]]/g, '') // 括号注释
    .replace(/\s+/g, ' ')
    .replace(/(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff\d])|(?<=\d)\s+(?=[\u3400-\u9fff])/g, '')
    .replace(EDGE_RE, '')
    .trim();
}

export function matchKey(raw: string): string {
  return normalizeName(raw).normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
}

export function isCjkName(s: string): boolean {
  return CJK_ONLY.test(s);
}

// ---------- 占位 / 复合 ----------

const PLACEHOLDER_RES = [
  /说话\s*人\s*\d+/,
  /^人\s*\d+$/,
  /^speaker\s*\d+$/i,
  /^(发言人|参会人|与会者|嘉宾)\s*[\dA-Z]{1,3}$/,
  /^(未具名|未标注|未署名|匿名|未分离|未知|不详)/,
];

export function isSpeakerPlaceholder(s: string): boolean {
  const n = normalizeName(s);
  return !!n && PLACEHOLDER_RES.some((re) => re.test(n));
}

const ROLE_HINT = /(负责人|经理|总监|主管|团队|律所|银行|公司|集团|研究院|住建|人员|代表|董事|方$|部$|线$|组$|处$|局$|厅$)/;

export interface NameExpression {
  kind: 'single' | 'compound' | 'placeholder' | 'empty';
  names: string[];
  note?: string;
}

export function parseNameExpression(raw: string): NameExpression {
  const n = normalizeName(raw);
  if (!n) return { kind: 'empty', names: [] };

  // 「说话人1 → 角色」「名字 → 角色」：左边是人，右边是注释
  const arrow = n.split(/\s*(?:→|->|=>)\s*/);
  if (arrow.length > 1) {
    const left = parseNameExpression(arrow[0]);
    if (left.kind === 'single') return { ...left, note: arrow.slice(1).join(' ') };
    return left;
  }

  if (PLACEHOLDER_RES.some((re) => re.test(n)) && !/[、,，;；/／]/.test(n)) {
    return { kind: 'placeholder', names: [] };
  }

  // 「陈建刚-大成律所」「金处-江苏住建」：CJK 名 + 连字符 + 机构
  const dash = n.match(/^([㐀-鿿]{2,4})\s*[-—–]\s*(.+)$/);
  if (dash && !PLACEHOLDER_RES.some((re) => re.test(n))) {
    return { kind: 'single', names: [dash[1]], note: dash[2] };
  }

  const parts = n.split(/\s*[、,，;；/／]\s*|\s+及\s+|\s+和\s+/).map(normalizeName).filter(Boolean);
  if (parts.length <= 1) {
    if (PLACEHOLDER_RES.some((re) => re.test(n))) return { kind: 'placeholder', names: [] };
    return { kind: 'single', names: [n] };
  }

  const real = parts.filter((p) => !PLACEHOLDER_RES.some((re) => re.test(p)));
  if (real.length === 0) return { kind: 'placeholder', names: [] };
  const people = real.filter((p) => !ROLE_HINT.test(p));
  const roles = real.filter((p) => ROLE_HINT.test(p));
  if (people.length === 1) {
    return roles.length > 0 ? { kind: 'single', names: people, note: roles.join(' / ') } : { kind: 'single', names: people };
  }
  if (people.length === 0) return { kind: 'single', names: [real[0]], note: real.slice(1).join(' / ') || undefined };
  return { kind: 'compound', names: people };
}

// ---------- 称谓 ----------

const COMPOUND_SURNAMES = ['欧阳', '司马', '上官', '诸葛', '东方', '皇甫', '尉迟', '公孙', '慕容', '司徒', '令狐', '宇文', '长孙', '夏侯', '轩辕', '端木', '西门', '南宫'];
const SURNAMES = new Set(Array.from(
  '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤常温康施文牛樊葛邢安齐易乔伍庞颜倪庄聂章鲁岳翟殷詹申欧耿关兰焦俞左柳甘祝包宁尚符舒阮柯纪梅童凌毕单季裴霍涂成苗谷盛曲翁冉骆蓝路游辛靳管柴蒙鲍华喻祁蒲房滕屈饶解牟艾尤阳时穆农司卓古吉缪简车项连芦麦褚娄窦戚岑景党宫费卜冷晏席卫米柏宗瞿桂全佟应臧闵苟邬边卞姬师和仇栾隋商刁沙荣巫寇桑郎甄丛仲虞敖巩明佘池查麻苑迟邝封佘',
));
const HONORIFIC_SUFFIXES = [
  '董事长', '总经理', '总监', '会长', '行长', '省长', '市长', '厅长', '局长', '处长', '部长', '司长', '主任',
  '经理', '老师', '博士', '律师', '老板', '老总', '书记', '院长', '校长', '所长', '教授',
  '总', '董', '局', '处', '哥', '姐', '叔', '姨', '爷',
].sort((a, b) => b.length - a.length);
const NICK_PREFIXES = ['老', '小', '阿'];

export function surnameOf(name: string): string | null {
  if (!isCjkName(name)) return null;
  for (const cs of COMPOUND_SURNAMES) if (name.startsWith(cs) && name.length > cs.length) return cs;
  return SURNAMES.has(name[0]) ? name[0] : null;
}

/** 是否像「姓+名」的完整中文姓名（2–4 字且以常见姓开头） */
export function looksLikeFullName(name: string): boolean {
  if (!isCjkName(name)) return false;
  const s = surnameOf(name);
  return !!s && name.length >= 2 && name.length <= s.length + 3;
}

export function givenNameOf(name: string): string | null {
  if (!looksLikeFullName(name)) return null;
  const s = surnameOf(name)!;
  return name.slice(s.length) || null;
}

export interface HonorificSplit {
  core: string;
  /** surname: 只剩姓（王总/老王）；full: 全名（田一总）；given: 名或昵称（一帆总/涛哥）；none: 无称谓 */
  form: 'surname' | 'full' | 'given' | 'none';
  honorific?: string;
}

export function stripHonorific(raw: string): HonorificSplit {
  const n = normalizeName(raw);
  if (!isCjkName(n) || n.length < 2) return { core: n, form: 'none' };
  const classify = (core: string, honorific: string): HonorificSplit => {
    if (core.length === 1) return { core, form: SURNAMES.has(core) ? 'surname' : 'given', honorific };
    return { core, form: looksLikeFullName(core) ? 'full' : 'given', honorific };
  };
  for (const suf of HONORIFIC_SUFFIXES) {
    if (n.endsWith(suf) && n.length > suf.length) return classify(n.slice(0, -suf.length), suf);
  }
  if (n.length === 2 && NICK_PREFIXES.includes(n[0])) return classify(n[1], n[0]);
  return { core: n, form: 'none' };
}

// ---------- 拼音 / 相似度 ----------

const pinyinCache = new Map<string, string[]>();
function syllables(raw: string): string[] {
  const n = normalizeName(raw);
  const hit = pinyinCache.get(n);
  if (hit) return hit;
  const out: string[] = [];
  let latin = '';
  for (const ch of Array.from(n)) {
    if (CJK.test(ch)) {
      if (latin.trim()) out.push(latin.trim().toLowerCase());
      latin = '';
      out.push(ch);
    } else if (/\s/.test(ch)) {
      if (latin.trim()) out.push(latin.trim().toLowerCase());
      latin = '';
    } else latin += ch;
  }
  if (latin.trim()) out.push(latin.trim().toLowerCase());
  const cjk = out.filter((x) => CJK.test(x)).join('');
  const py = cjk ? pinyin(cjk, { toneType: 'none', type: 'array', surname: 'head' }) : [];
  let i = 0;
  const res = out.map((x) => (CJK.test(x) ? String(py[i++] ?? x).replace(/ü/g, 'v') : x));
  pinyinCache.set(n, res);
  return res;
}

export function pinyinKey(raw: string): string {
  return syllables(raw).join(' ');
}

function fuzzySyl(s: string): string {
  return s
    .replace(/^zh/, 'z').replace(/^ch/, 'c').replace(/^sh/, 's')
    .replace(/^l/, 'n').replace(/^h(?=u)/, 'f')
    .replace(/ing$/, 'in').replace(/eng$/, 'en').replace(/ang$/, 'an');
}

export function fuzzyPinyinKey(raw: string): string {
  return syllables(raw).map(fuzzySyl).join(' ');
}

export function editDistance(a: string, b: string): number {
  const x = Array.from(a), y = Array.from(b);
  const dp = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= y.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (x[i - 1] === y[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[y.length];
}

/** 中英混写拆分：孙正刚Marc / Marc 孙正刚 → { cjk: 孙正刚, latin: Marc } */
export function splitMixedScript(raw: string): { cjk: string; latin: string } | null {
  const n = normalizeName(raw);
  let m = n.match(/^([\u3400-\u9fff]{2,4})\s*([A-Za-z][A-Za-z .'-]+)$/);
  if (m) return { cjk: m[1], latin: m[2].trim() };
  m = n.match(/^([A-Za-z][A-Za-z .'-]+?)\s*([\u3400-\u9fff]{2,4})$/);
  if (m) return { cjk: m[2], latin: m[1].trim() };
  return null;
}

/**
 * 罗马化紧凑键，用于中文名 ↔ 拼音/英文写法互认：
 *   肖锦琨        → xiaojinkun（姓前）, jinkunxiao（名前）
 *   Ken Jinkun Xiao → kenjinkunxiao, jinkunxiao（去掉英文名）
 * 只对完整中文姓名 / 纯拉丁名生效，短于 5 个字母的键丢弃。
 */
export function romanizedKeys(raw: string): string[] {
  const n = normalizeName(raw);
  const out = new Set<string>();
  if (looksLikeFullName(n)) {
    const s = surnameOf(n)!;
    const sp = syllables(s).join('');
    const gp = syllables(n.slice(s.length)).join('');
    out.add(sp + gp);
    out.add(gp + sp);
  } else if (/^[A-Za-z][A-Za-z .'-]*$/.test(n)) {
    const toks = n.toLowerCase().split(/[\s.'-]+/).filter(Boolean);
    out.add(toks.join(''));
    if (toks.length >= 3) out.add(toks.slice(1).join(''));
  }
  return [...out].filter((k) => k.length >= 5);
}

// ---------- 别名清洗 ----------

export function isJunkAlias(raw: string): boolean {
  const n = normalizeName(raw);
  if (!n) return true;
  if (/_TMP$/i.test(n) || /^测试/.test(n)) return true;
  return isSpeakerPlaceholder(n) && parseNameExpression(n).kind === 'placeholder';
}

/** 把别名清洗成单个可用名字；无法得到单人名字时返回 null */
export function cleanAlias(raw: string): string | null {
  if (isJunkAlias(raw)) return null;
  const e = parseNameExpression(raw);
  if (e.kind !== 'single') return null;
  return e.names[0] ?? null;
}
