import { describe, it, expect } from 'vitest';
import {
  normalizeName,
  matchKey,
  parseNameExpression,
  stripHonorific,
  pinyinKey,
  fuzzyPinyinKey,
  editDistance,
  isJunkAlias,
  cleanAlias,
} from '../../../src/modules/meeting-notes/parse/nameNormalize.js';

describe('normalizeName', () => {
  it('去括号注释（保持旧行为）', () => {
    expect(normalizeName('东莲 (副总裁)')).toBe('东莲');
    expect(normalizeName('（列席）')).toBe('');
  });
  it('NFKC：康熙部首/全角统一', () => {
    expect(normalizeName('阿⽢')).toBe('阿甘');
    expect(normalizeName('说话⼈2')).toBe('说话人2');
    expect(normalizeName('ＡＢＣ　王林')).toBe('ABC 王林');
  });
  it('中文标点与英文缩写点保留', () => {
    expect(normalizeName('客户 A：万寿路六号院')).toBe('客户 A：万寿路六号院');
    expect(normalizeName('Omar K.')).toBe('Omar K.');
    expect(matchKey('客户 A：万寿路')).toBe(matchKey('客户 A:万寿路'));
  });
  it('中文名中间空格去掉，英文名保留单空格', () => {
    expect(normalizeName('王 林')).toBe('王林');
    expect(normalizeName('  Wei   Tan ')).toBe('Wei Tan');
  });
  it('去零宽字符、前导 @、首尾标点', () => {
    expect(normalizeName('​@Damon：')).toBe('Damon');
    expect(normalizeName('“张伟”')).toBe('张伟');
  });
  it('matchKey 英文不区分大小写', () => {
    expect(matchKey('KENNY')).toBe(matchKey('Kenny'));
    expect(matchKey('王 林')).toBe('王林');
  });
});

describe('parseNameExpression', () => {
  it('说话人占位', () => {
    for (const s of ['说话人1', '说话⼈2', '说话人 10', '805-洽谈室2-说话人01', '人 1', 'Speaker 3', '未具名发言者', '未标注说话人', '匿名提问投资者']) {
      expect(parseNameExpression(s).kind, s).toBe('placeholder');
    }
  });
  it('复合名拆分', () => {
    expect(parseNameExpression('王瑞、刘宇、刘静')).toEqual({ kind: 'compound', names: ['王瑞', '刘宇', '刘静'] });
    expect(parseNameExpression('王五 / 张三')).toEqual({ kind: 'compound', names: ['王五', '张三'] });
    expect(parseNameExpression('齐哥、尤梦').names).toEqual(['齐哥', '尤梦']);
  });
  it('名字/角色 → 单人带注释', () => {
    expect(parseNameExpression('孙鹏/产品负责人')).toEqual({ kind: 'single', names: ['孙鹏'], note: '产品负责人' });
    expect(parseNameExpression('陈建刚-大成律所')).toEqual({ kind: 'single', names: ['陈建刚'], note: '大成律所' });
  });
  it('说话人 → 角色 属于占位', () => {
    expect(parseNameExpression('说话人1 → 业务线总负责人').kind).toBe('placeholder');
  });
  it('普通名字', () => {
    expect(parseNameExpression('张伟')).toEqual({ kind: 'single', names: ['张伟'] });
    expect(parseNameExpression('Ken Jinkun Xiao')).toEqual({ kind: 'single', names: ['Ken Jinkun Xiao'] });
  });
});

describe('stripHonorific', () => {
  it('姓+称谓 → 仅姓', () => {
    expect(stripHonorific('王总')).toMatchObject({ core: '王', form: 'surname' });
    expect(stripHonorific('老王')).toMatchObject({ core: '王', form: 'surname' });
    expect(stripHonorific('小赵')).toMatchObject({ core: '赵', form: 'surname' });
    expect(stripHonorific('徐董事长')).toMatchObject({ core: '徐', form: 'surname' });
    expect(stripHonorific('金处长')).toMatchObject({ core: '金', form: 'surname' });
  });
  it('全名+称谓 → 全名', () => {
    expect(stripHonorific('田一总')).toMatchObject({ core: '田一', form: 'full' });
    expect(stripHonorific('陈一鸣会长')).toMatchObject({ core: '陈一鸣', form: 'full' });
    expect(stripHonorific('林峰部长')).toMatchObject({ core: '林峰', form: 'full' });
  });
  it('名+称谓 → 名', () => {
    expect(stripHonorific('一帆总')).toMatchObject({ core: '一帆', form: 'given' });
    expect(stripHonorific('永邦总')).toMatchObject({ core: '永邦', form: 'given' });
  });
  it('无称谓不变', () => {
    expect(stripHonorific('张伟')).toMatchObject({ core: '张伟', form: 'none' });
    expect(stripHonorific('Damon')).toMatchObject({ core: 'Damon', form: 'none' });
  });
});

describe('pinyin & 编辑距离', () => {
  it('同音字同 key', () => {
    expect(pinyinKey('王丽')).toBe(pinyinKey('王黎'));
    expect(pinyinKey('陈月斌')).toBe(pinyinKey('陈跃斌'));
    expect(pinyinKey('王林')).not.toBe(pinyinKey('王波'));
  });
  it('模糊音 l/n、in/ing、zh/z', () => {
    expect(fuzzyPinyinKey('刘静')).toBe(fuzzyPinyinKey('牛进'));
    expect(fuzzyPinyinKey('张三')).toBe(fuzzyPinyinKey('臧三'));
  });
  it('editDistance', () => {
    expect(editDistance('王林', '王琳')).toBe(1);
    expect(editDistance('冠和', '冠恒')).toBe(1);
    expect(editDistance('张伟', '张伟')).toBe(0);
  });
});

describe('alias 清洗', () => {
  it('测试残留、说话人占位是垃圾别名', () => {
    expect(isJunkAlias('测试合并源_TMP')).toBe(true);
    expect(isJunkAlias('老_TMP')).toBe(true);
    expect(isJunkAlias('说话人5')).toBe(true);
    expect(isJunkAlias('智能纪要·黄老师')).toBe(false);
    expect(isJunkAlias('张总')).toBe(false);
  });
  it('cleanAlias 剥掉复合里的占位部分', () => {
    expect(cleanAlias('赵一萌/说话人2')).toBe('赵一萌');
    expect(cleanAlias('@Damon')).toBe('Damon');
    expect(cleanAlias('说话人5')).toBeNull();
  });
});
