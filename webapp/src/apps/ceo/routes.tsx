import { lazy } from 'react';
import { Navigate, Route } from 'react-router-dom';

const CeoWorldShell = lazy(() => import('./WorldShell').then(m => ({ default: m.WorldShell })));
const CeoExternalMeetingsPane = lazy(() => import('./external/ExternalMeetingsPane').then(m => ({ default: m.ExternalMeetingsPane })));
const CeoExternalLibraryPane = lazy(() => import('./external/ExternalLibraryPane').then(m => ({ default: m.ExternalLibraryPane })));
const CEOHomePane = lazy(() => import('./CEOHomePane').then(m => ({ default: m.CEOHomePane })));
const CeoRoomStub = lazy(() => import('./RoomStub').then(m => ({ default: m.RoomStub })));
const CeoPanorama = lazy(() => import('./panorama').then(m => ({ default: m.Panorama })));
const CeoBrainShell = lazy(() => import('./brain/BrainShell').then(m => ({ default: m.BrainShell })));
const CeoBrainStub = lazy(() => import('./brain/BrainStub').then(m => ({ default: m.BrainStub })));
const CeoCompass = lazy(() => import('./rooms/Compass').then(m => ({ default: m.Compass })));
const CeoProjectAtlas = lazy(() => import('./rooms/Compass/ProjectAtlas').then(m => ({ default: m.ProjectAtlas })));
const CeoBoardroom = lazy(() => import('./rooms/Boardroom').then(m => ({ default: m.Boardroom })));
const CeoTower = lazy(() => import('./rooms/Tower').then(m => ({ default: m.Tower })));
const CeoWarRoom = lazy(() => import('./rooms/WarRoom').then(m => ({ default: m.WarRoom })));
const CeoSandboxDetail = lazy(() => import('./rooms/WarRoom/SandboxDetail').then(m => ({ default: m.SandboxDetail })));
const CeoSituation = lazy(() => import('./rooms/Situation').then(m => ({ default: m.Situation })));
const CeoBalcony = lazy(() => import('./rooms/Balcony').then(m => ({ default: m.Balcony })));
const CeoPlanningPage = lazy(() => import('./planning/PlanningPage').then(m => ({ default: m.PlanningPage })));

export const ceoRoutes = (
  <Route path="/ceo" element={<CeoWorldShell />}>
    <Route index element={<Navigate to="internal/ceo" replace />} />
    <Route path="external" element={<Navigate to="meetings" replace />} />
    <Route path="external/meetings" element={<CeoExternalMeetingsPane />} />
    <Route path="external/library" element={<CeoExternalLibraryPane />} />
    <Route path="internal" element={<Navigate to="ceo" replace />} />
    <Route path="internal/ceo" element={<CEOHomePane />} />
    <Route path="internal/ceo/panorama" element={<CeoPanorama />} />
    <Route path="internal/ceo/compass" element={<CeoCompass />} />
    <Route path="internal/ceo/compass/atlas" element={<CeoProjectAtlas />} />
    <Route path="internal/ceo/boardroom" element={<CeoBoardroom />} />
    <Route path="internal/ceo/tower" element={<CeoTower />} />
    <Route path="internal/ceo/war-room" element={<CeoWarRoom />} />
    <Route path="internal/ceo/war-room/sandbox/:id" element={<CeoSandboxDetail />} />
    <Route path="internal/ceo/situation" element={<CeoSituation />} />
    <Route path="internal/ceo/balcony" element={<CeoBalcony />} />
    <Route path="internal/ceo/planning" element={<CeoPlanningPage />} />
    <Route path="internal/ceo/:room" element={<CeoRoomStub />} />
    <Route path="internal/brain" element={<CeoBrainShell />}>
      <Route index element={<Navigate to="expert-library" replace />} />
      <Route path=":sub" element={<CeoBrainStub />} />
    </Route>
  </Route>
);
