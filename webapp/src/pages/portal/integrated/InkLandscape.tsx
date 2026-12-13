import { memo, useId } from 'react';
import { Letters, Pavilion, Sails, Study } from './InkScenes';

type Point = [x: number, y: number];
const round = (v: number) => Math.round(v * 10) / 10;

// 山脊、皴笔和松针按层合并为路径。固定轮廓在模块加载时只算一次。
function ridge(points: Point[], base: number, opacity: number, pines = 0) {
  const left = points[0][0], right = points[points.length - 1][0];
  let edge = '', brush = '', trees = '', segment = 1;
  for (let x = left; x <= right; x += 2) {
    if (x > points[segment][0]) segment++;
    const [x0, y0] = points[segment - 1], [x1, y1] = points[segment];
    const t = x + left + base;
    const noise = 1.8 * Math.sin(t / 5) + Math.sin(t / 2) + 0.8 * Math.sin(t * 3.7);
    const y = round(y0 + (x - x0) * (y1 - y0) / (x1 - x0) + noise);
    edge += `${edge ? 'L' : 'M'}${x} ${y}`;
    const depth = base - y;
    if (depth < 7 || Math.cos(t * 2.4) < -0.38) continue;
    const length = round(depth * (0.52 + Math.sin(t * 4.5) * 0.45));
    brush += `M${x} ${y}q-3 3 -${round(3 + length / 6)} ${length}`;

    if (!pines || depth < 12 || Math.sin(t * 2) < 0.25) continue;
    const height = round(2 + pines * (0.5 + Math.sin(t * 0.78) * 0.5) ** 2);
    trees += `M${x} ${round(y + 2)}v-${round(height + 2)}`;
    for (let b = 1; b <= 5; b++) {
      const width = round(height * b / 26), drop = round(height / 5);
      trees += `M${round(x - width)} ${round(y - height + b * height / 6)}l${width} -${drop}l${width} ${drop}`;
    }
  }
  return { edge, brush, trees, fill: `${edge}L${right} ${base}H${left}Z`, opacity };
}

const mountains = [
  ridge([[30,121],[115,80],[132,82],[171,54],[201,63],[219,56],[251,81],[290,81],
    [320,60],[340,71],[376,77],[426,57],[437,48],[461,62],[483,69],[520,22],[538,31],[565,18],[607,50]],126,0.2),
  ridge([[0,137],[81,99],[124,110],[148,102],[173,108],[198,89],[231,61],[258,78],
    [274,75],[290,98],[319,94],[332,107],[350,114]],137,0.34),
  ridge([[265,119],[311,103],[355,88],[378,91],[393,88],[438,66],[455,80],
    [467,72],[491,57],[534,77],[595,41]],122,0.33),
  ridge([[6,125],[70,118],[92,103],[128,112],[155,95],[204,107],[221,102],[251,121],[284,128]],135,0.43,6),
  ridge([[355,125],[397,111],[428,98],[451,104],[478,84],[525,70],[566,60],[606,85]],133,0.57,10),
  ridge([[433,143],[463,128],[495,124],[526,110],[540,114],[555,107],[578,91],[602,92]],156,0.74,18),
];

const ripple = Array.from({ length: 95 }, (_, i) => {
  const x = 70 + (i * 73) % 475, y = 121 + (i * i * 7 + i) % 39;
  return x > 280 && x < 379 && y < 140 ? '' : `M${x} ${y}h${2 + (i * 17) % 29}`;
}).join('');

type Scene = 'river' | 'pavilion' | 'sails' | 'study' | 'letters';
const riverBanks = [
  { ...mountains[0], transform: 'translate(0 -2) scale(1 .89)' },
  { ...mountains[2], transform: 'translate(45 -32) scale(.94 1.21)' },
];

export const InkLandscape = memo(function InkLandscape({ scene = 'river' }: { scene?: Scene }) {
  const id = useId();
  const sailing = scene === 'sails';
  const closeUp = scene === 'study' || scene === 'letters';
  return (
    <svg className="desk-landscape" data-scene={scene} viewBox="0 0 600 172" preserveAspectRatio="xMaxYMid meet"
      aria-hidden={true} focusable="false">
      <defs>
        <linearGradient id={id + 'fade'}>
          <stop stopColor="white" stopOpacity="0" />
          <stop offset=".33" stopColor="white" />
          <stop offset=".91" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity=".12" />
        </linearGradient>
        <linearGradient id={id + 'wash'} x2="0" y2="1">
          <stop stopColor="var(--desk-mount)" />
          <stop offset=".96" stopColor="var(--desk-mount)" stopOpacity=".06" />
        </linearGradient>
        <linearGradient id={id + 'sun'} x2="0" y2="1">
          <stop stopColor="var(--desk-seal)" />
          <stop offset="1" stopColor="var(--desk-accent)" stopOpacity=".56" />
        </linearGradient>
        <mask id={id + 'mist'}>
          <rect width="600" height="172" fill={`url(#${id}fade)`} />
        </mask>
      </defs>
      <g mask={`url(#${id}mist)`} color="var(--desk-mount)" strokeLinecap="round">
        {!sailing && !closeUp && <circle cx="393" cy="52" r="26" fill={`url(#${id}sun)`} opacity=".93" />}
        {(sailing ? riverBanks : mountains).map(({ edge, brush, trees, fill, opacity }, index) => (
          <g key={index} transform={sailing ? riverBanks[index].transform : undefined}
            opacity={closeUp ? opacity * .43 : opacity} fill="none" stroke="currentColor">
            <path d={fill} stroke="none" fill={`url(#${id}wash)`} />
            <path d={edge} opacity=".68" />
            <path d={brush} opacity=".24" strokeWidth=".9" />
            {trees && <path d={trees} opacity=".9" strokeWidth=".9" />}
          </g>
        ))}
        {!closeUp && <path d={ripple} fill="none" stroke="currentColor" opacity=".2" strokeWidth=".6" />}
        <path d="M236 33q3 -.5 5 2q1 -2.5 5 -3.5M255 24q4 -.5 6 2q1 -2.5 6 -3.5
          M282 37q2 -.5 4 2q1 -2.5 4 -3.5M293 22q2 -.5 3 2q1 -2.5 3 -3.5"
          fill="none" stroke="currentColor" opacity=".88" strokeWidth="1.15" />
        {scene === 'pavilion' && <Pavilion />}
        {scene === 'sails' && <Sails id={id} />}
        {scene === 'study' && <Study />}
        {scene === 'letters' && <Letters />}
        {scene === 'river' && <g transform="translate(319 132)" fill="currentColor">
          <path d="M-18 -2Q-4 0 18 -2l-6 4h-23Z M-10 -2q1-6 4-6h8q2 1 3 6Z M8 -1l1-8 3 7Z" />
          <circle cx="9" cy="-9" r="1.6" />
          <path d="M8 -6l14 10" stroke="currentColor" />
          <path d="M-14 5h27m-18 3h9" stroke="currentColor" opacity=".5" />
        </g>}
      </g>
    </svg>
  );
});
