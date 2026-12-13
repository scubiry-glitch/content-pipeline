export type Person = { id: string; name: string; role?: string | null; rawLabel?: string };
type Evidence = {
  name: string;
  line: number;
  kind: 'list' | 'intro' | 'address' | 'channel' | 'peer';
  role?: string;
  origin?: string;
};
type Speaker = { label: string; chars: number; personId?: string | null };
export type Input = {
  source: string;
  meetingId?: string;
  previous?: Person[];
  generated?: Person[];
  proposals?: string[];
  rejected?: string[];
  confirmed?: { id: string; raw_label: string; name: string }[];
  protected?: boolean;
  peers?: Evidence[];
  speakers?: Speaker[];
};
const room = /^(?:机主|.*共享音频|.*会议室|(?:\d{3}|\dF)-[^-]+)$/;
const numbered = /^(?:.*-)?(?:发言人|说话人|speaker)\s*[\dA-Z]+$/i;
const surname =
  '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜谢邹喻柏水窦章云苏潘葛范彭郎鲁韦马苗方任袁柳史唐费薛雷贺倪汤殷罗毕郝安常傅齐康伍余顾孟黄穆萧尹姚邵汪祁毛禹狄米贝戴宋庞熊纪舒屈项祝董梁杜阮蓝季贾江童郭林钟徐邱高夏蔡田胡霍万卢柯莫房裘丁邓白廖石崔包龚程邢裴陆荣翁荀惠于封储段侯龙叶黎刘景詹付肖左';
const title = '(?:总|博士|院长|行长|老师|局长|主任|市长|处长)';
const valid = new RegExp(
  '^(?:[' + surname + '][一-龥]{1,2}(?:团队)?|[' + surname + ']' + title + '|[A-Z][a-z]{2,16})$',
);
const negative = /缺席|请假|未到|未出席|待邀|未参加|未参会|不参加/;
export function extract(source: string): Evidence[] {
  const found = new Map<string, Evidence>();
  source.split(/\r?\n/).forEach((raw, i) => {
    const text = raw.replace(/[*_]/g, '');
    function put(name: string, kind: Evidence['kind'], role?: string) {
      if (
        !valid.test(name) ||
        /公司|银行|平台|产品|部门|业务|经理|项目|代表|同事|主管|负责人|合作|团队$/.test(name.replace(/团队$/, ''))
      )
        return;
      if (!found.has(name) || found.get(name)?.kind === 'address')
        found.set(name, { name, line: i + 1, kind, ...(role ? { role } : {}) });
    }
    const list = text.match(
      /(?:^[-#>\s]*|[。；|]\s*)(?:参会(?:人员|人|方|名单)?|出席(?:人员)?|与会(?:人员)?|参加人员|嘉宾名单)\s*[:：]([^。；;]+)/,
    );
    for (const part of list?.[1].split(/[、，,](?![^（(]*[）)])/u) ?? []) {
      if (negative.test(part)) continue;
      const m = part.trim().match(/^([^（( ]+?)(?:[（(]([^）)]*)[）)])?等?$/);
      if (m) put(m[1], 'list', m[2]);
    }
    for (const m of text.matchAll(/(?:^|[，。！：:\s])(?:我是|我叫)(.{2,28}?)(?=[，。！、\s]|$)/gu)) {
      const x = m[1].match(/^(.*(?:公司|集团|银行|产品|研发|运营|经理|中心|研究院|负责人))?([一-龥]{2,3})$/);
      if (
        x &&
        (x[1] || m[0].includes('我叫') || /大家好|您好|自我介绍/.test(text.slice(0, 35))) &&
        !/角色扮演|假设|请把我当作|举个例子/.test(text)
      )
        put(x[2], 'intro', x[1]);
    }
    if (
      (/出席|参会嘉宾|下面有请|首先请/.test(text) ||
        (/先生|女士/.test(text) && /先生|女士/.test(text.replace(/先生|女士/, '')))) &&
      !negative.test(text)
    ) {
      for (const m of text.matchAll(
        new RegExp(
          '(?:经理|总裁|负责人|局长|书记|秘书长|总监|主任|市长|经理。)([' +
            surname +
            '][一-龥]{1,2})(?:先生|女士|同志)',
          'g',
        ),
      ))
        put(m[1], 'intro');
    }
    for (const m of text.matchAll(
      new RegExp(
        '(?:刚才|刚刚|感谢|介绍(?:研究院)?|谢谢)(?:那个|我们)?([' +
          surname +
          ']' +
          title +
          ')(?=提|来访|说|讲|介绍|[。，！])',
        'g',
      ),
    ))
      put(m[1], 'address', '现场称谓，实名待核');
  });
  return [...found.values()];
}
type Document = { workspace: string; event: string; source: string; id?: string };
export function sibling(a: Document, b: Document): Evidence[] {
  if (!a.workspace || a.workspace !== b.workspace || !a.event || a.event !== b.event) return [];
  return extract(b.source)
    .filter((x) => x.kind !== 'address')
    .map((x) => ({ ...x, kind: 'peer', origin: b.id }));
}
export function promote(input: Input) {
  const {
    source,
    previous = [],
    generated = [],
    confirmed = [],
    rejected = [],
    proposals = [],
    peers = [],
  } = input;
  const evidence = extract(source).concat(peers);
  const lines = source.split(/\r?\n/);
  const prefix = 'local:attendance:' + (input.meetingId ? input.meetingId + ':' : '');
  const people: Person[] = [],
    receipts: Array<{ name: string; reason: string; evidence?: Evidence }> = [];
  const record = (name: string, reason: string, e?: Evidence) => receipts.push({ name, reason, evidence: e });
  function accept(p: Person, e?: Evidence, locked = false) {
    const label = p.rawLabel || p.name;
    const binding = confirmed.find((c) => c.raw_label === label || c.name === p.name);
    if (
      binding &&
      binding.name !== p.name &&
      evidence.some((x) => x.name === binding.name) &&
      evidence.some((x) => x.name === p.name)
    )
      return record(p.name, 'alias_conflict', e);
    if ((!binding || binding.raw_label !== label) && (rejected.includes(label) || rejected.includes(p.name)))
      return record(p.name, 'rejected', e);
    if (room.test(p.name)) return record(p.name, 'device', e);
    if (!locked && !binding) {
      const account = p.name.match(/^([^（(]+)[（(]([^）)]+)[）)]$/);
      if (account && people.some((x) => account[1] === x.name || account[2] === x.name))
        return record(p.name, 'account_overlap', e);
    }
    const next = binding ? { ...p, id: binding.id, name: binding.name } : p;
    if (people.some((x) => x.id === next.id || x.name === next.name || x.rawLabel === label))
      return record(p.name, 'covered', e);
    people.push(next);
    record(p.name, locked ? 'preserved' : 'accepted', e);
  }
  for (const p of previous)
    if (input.protected || p.id?.startsWith('local:') || confirmed.some((c) => c.id === p.id))
      accept(p, undefined, true);
  for (const c of confirmed) {
    const present =
      evidence.some((e) => e.name === c.raw_label || e.name === c.name) ||
      input.speakers?.some((s) => s.label === c.raw_label && s.chars > 0);
    if (present) accept({ id: c.id, name: c.name }, undefined, true);
    else if (!people.some((p) => p.id === c.id)) record(c.raw_label, 'binding_without_attendance');
  }
  for (const p of generated) {
    const intro = numbered.test(p.name)
      ? evidence.filter((e) => e.kind === 'intro' && lines[e.line - 1]?.trim().split(/[：:（( ]/)[0] === p.name)
      : [];
    if (intro.length > 1) record(p.name, 'mixed_channel');
    if (
      intro.length === 1 &&
      !people.some((x) => x.rawLabel === p.name || x.id === p.id) &&
      !rejected.includes(intro[0].name) &&
      !confirmed.some((c) => c.raw_label === p.name) &&
      !room.test(p.name) &&
      !p.name.includes('-')
    ) {
      accept({ ...p, name: intro[0].name, rawLabel: p.name }, intro[0]);
      continue;
    }
    if (numbered.test(p.name) && people.some((x) => x.rawLabel === p.name)) record(p.name, 'covered');
    else accept(p);
  }
  for (const e of evidence) {
    if (e.kind === 'address' && people.some((p) => p.name.startsWith(e.name[0]) && p.name !== e.name)) {
      record(e.name, 'ambiguous_address', e);
      continue;
    }
    accept(
      {
        id: prefix + e.name,
        name: e.name,
        role: e.role || (e.name.endsWith('团队') ? '团队，个人出席待核' : '仅本场，身份待核'),
      },
      e,
    );
  }
  for (const name of proposals) {
    const key = name.replace(/[（(][^()（）]*[）)]$/, '').trim();
    const linked = receipts.find((x) => x.name === key);
    record(name, linked?.reason ?? 'unsupported', linked?.evidence);
  }
  return { people, receipts };
}
export function audit(source: string, people: Person[], speakers: Speaker[]) {
  const reasons: string[] = [];
  const seen = (label: string) => people.some((p) => p.name === label || p.rawLabel === label);
  const evidence = extract(source);
  if (evidence.some((x) => !seen(x.name))) reasons.push('missing_attendee');
  if (speakers.some((s) => !s.personId && s.chars >= 60 && !seen(s.label) && !room.test(s.label)))
    reasons.push('unresolved_speech');
  if (
    speakers.length === 1 &&
    (evidence.some((e) => e.kind === 'address') ||
      /(我打断你一下|刚才.{1,4}提到|对您的问题|你刚才说)/.test(source))
  )
    reasons.push('single_account_dialogue');
  if (people.some((p) => room.test(p.name))) reasons.push('device_as_person');
  if (people.some((p) => numbered.test(p.name) && !p.role)) reasons.push('unresolved_channel');
  return reasons;
}

// A transcript label proves a channel. It cannot by itself authorize a global binding.
export function batchAttendance(input: Input) {
  const peers = [...(input.peers ?? [])];
  for (const speaker of input.speakers ?? []) {
    const name = speaker.label.trim();
    if (!name || speaker.chars < 60 || room.test(name) || numbered.test(name) || name.length > 28) continue;
    const i = input.source
      .split(/\r?\n/)
      .findIndex(
        (line) => line.trim().startsWith(name) && /^\s*[(（]?\d{1,2}:\d\d/.test(line.trim().slice(name.length)),
      );
    if (i < 0 || !input.proposals?.includes(name)) continue;
    peers.push({ name, line: i + 1, kind: 'channel', role: '发言账号，实名待核' });
  }
  const result = promote({ ...input, protected: true, peers });
  const reasons = audit(input.source, result.people, input.speakers ?? []);
  return { ...result, reasons };
}
