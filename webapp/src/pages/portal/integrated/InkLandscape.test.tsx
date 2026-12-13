import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { InkLandscape } from './InkLandscape';

it('案头水墨图随主题配色，纯装饰，渲染时不请求资源', () => {
  const html = renderToStaticMarkup(<InkLandscape />);
  expect(html).toContain('class="desk-landscape"');
  expect(html).toContain('viewBox="0 0 600 172"');
  expect(html).toContain('aria-hidden="true"');
  expect(html).toContain('var(--desk-mount)');
  expect(html).toContain('var(--desk-seal)');
  expect(html).not.toMatch(/<image|https?:|NaN|Infinity/);
  expect(html).toBe(renderToStaticMarkup(<InkLandscape />));
});

it('多个画幅的蒙版和渐变不会互相覆盖', () => {
  const html = renderToStaticMarkup(<><InkLandscape /><InkLandscape scene="pavilion" />
    <InkLandscape scene="sails" /><InkLandscape scene="sails" /></>);
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1]);
  expect(ids.length).toBeGreaterThan(0);
  expect(new Set(ids).size).toBe(ids.length);
  for (const match of html.matchAll(/url\(#([^)]+)\)/g)) {
    expect(ids).toContain(match[1]);
  }
});
