type Binding = { kind: 'owner' | 'related' | 'hint' | 'ambiguous'; term: string };

export type RouteTerms = { subjectsAny: string[]; bindings?: Binding[] };

export function describeRouteTerms(rule: RouteTerms) {
  const { bindings } = rule;
  if (!bindings) return rule.subjectsAny.join('、');
  const labels = {
    owner: '目标主体',
    related: '关联主体',
    hint: '仅本规则提示 · 待核',
    ambiguous: '同名歧义 · 未启用',
  };
  return (Object.keys(labels) as Binding['kind'][])
    .map((kind) => {
      const terms = bindings.filter((b) => b.kind === kind).map((b) => b.term);
      return terms.length ? labels[kind] + ' ' + terms.join('、') : '';
    })
    .filter(Boolean)
    .join(' ｜ ');
}
