// 独立路由预取模块：只包含动态 import()，避免在 Shell 与 routes 之间产生循环依赖。

export const loadCeoWorldShell = () => import('./WorldShell').then(m => ({ default: m.WorldShell }));
export const loadCeoExternalMeetings = () => import('./external/ExternalMeetingsPane').then(m => ({ default: m.ExternalMeetingsPane }));
export const loadCeoExternalLibrary = () => import('./external/ExternalLibraryPane').then(m => ({ default: m.ExternalLibraryPane }));
export const loadCeoHomePane = () => import('./CEOHomePane').then(m => ({ default: m.CEOHomePane }));
export const loadCeoRoomStub = () => import('./RoomStub').then(m => ({ default: m.RoomStub }));
export const loadCeoPanorama = () => import('./panorama').then(m => ({ default: m.Panorama }));
export const loadCeoBrainShell = () => import('./brain/BrainShell').then(m => ({ default: m.BrainShell }));
export const loadCeoBrainStub = () => import('./brain/BrainStub').then(m => ({ default: m.BrainStub }));
export const loadCeoCompass = () => import('./rooms/Compass').then(m => ({ default: m.Compass }));
export const loadCeoProjectAtlas = () => import('./rooms/Compass/ProjectAtlas').then(m => ({ default: m.ProjectAtlas }));
export const loadCeoBoardroom = () => import('./rooms/Boardroom').then(m => ({ default: m.Boardroom }));
export const loadCeoTower = () => import('./rooms/Tower').then(m => ({ default: m.Tower }));
export const loadCeoWarRoom = () => import('./rooms/WarRoom').then(m => ({ default: m.WarRoom }));
export const loadCeoSandboxDetail = () => import('./rooms/WarRoom/SandboxDetail').then(m => ({ default: m.SandboxDetail }));
export const loadCeoSituation = () => import('./rooms/Situation').then(m => ({ default: m.Situation }));
export const loadCeoBalcony = () => import('./rooms/Balcony').then(m => ({ default: m.Balcony }));
export const loadCeoPlanningPage = () => import('./planning/PlanningPage').then(m => ({ default: m.PlanningPage }));

const prefetched = new Set<string>();

function runOnce(key: string, fn: () => Promise<unknown>) {
  if (prefetched.has(key)) return Promise.resolve();
  prefetched.add(key);
  return fn().catch(() => {
    prefetched.delete(key);
  });
}

export function preloadCeoPath(to: string) {
  const path = to.split('?')[0].replace(/\/+$/, '') || '/ceo';
  if (!path.startsWith('/ceo')) return Promise.resolve();

  const loaders: Array<[string, () => Promise<unknown>]> = [['shell', loadCeoWorldShell]];
  const add = (key: string, fn: () => Promise<unknown>) => loaders.push([key, fn]);

  if (path === '/ceo' || path === '/ceo/internal' || path === '/ceo/internal/ceo') add('home', loadCeoHomePane);
  else if (path === '/ceo/external' || path === '/ceo/external/meetings') add('ext:meetings', loadCeoExternalMeetings);
  else if (path === '/ceo/external/library') add('ext:library', loadCeoExternalLibrary);
  else if (path === '/ceo/internal/ceo/panorama') add('panorama', loadCeoPanorama);
  else if (path === '/ceo/internal/ceo/compass') add('compass', loadCeoCompass);
  else if (path === '/ceo/internal/ceo/compass/atlas') add('atlas', loadCeoProjectAtlas);
  else if (path === '/ceo/internal/ceo/boardroom') add('boardroom', loadCeoBoardroom);
  else if (path === '/ceo/internal/ceo/tower') add('tower', loadCeoTower);
  else if (path === '/ceo/internal/ceo/war-room') add('war-room', loadCeoWarRoom);
  else if (path.startsWith('/ceo/internal/ceo/war-room/sandbox/')) add('sandbox', loadCeoSandboxDetail);
  else if (path === '/ceo/internal/ceo/situation') add('situation', loadCeoSituation);
  else if (path === '/ceo/internal/ceo/balcony') add('balcony', loadCeoBalcony);
  else if (path === '/ceo/internal/ceo/planning') add('planning', loadCeoPlanningPage);
  else if (path.startsWith('/ceo/internal/brain')) {
    add('brain-shell', loadCeoBrainShell);
    add('brain-stub', loadCeoBrainStub);
  } else if (path.startsWith('/ceo/internal/ceo/')) {
    add('room-stub', loadCeoRoomStub);
  }

  return Promise.all(loaders.map(([key, fn]) => runOnce(key, fn)));
}
