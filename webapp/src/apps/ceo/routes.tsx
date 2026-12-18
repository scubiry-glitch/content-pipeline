import { lazy } from 'react';
import { Navigate, Route } from 'react-router-dom';
import {
  loadCeoBalcony,
  loadCeoBoardroom,
  loadCeoBrainShell,
  loadCeoBrainStub,
  loadCeoCompass,
  loadCeoExternalLibrary,
  loadCeoExternalMeetings,
  loadCeoHomePane,
  loadCeoPanorama,
  loadCeoPlanningPage,
  loadCeoProjectAtlas,
  loadCeoRoomStub,
  loadCeoSandboxDetail,
  loadCeoSituation,
  loadCeoTower,
  loadCeoWarRoom,
  loadCeoWorldShell,
} from './preload';

const ExecutionLedger = lazy(() => import('./external/ExecutionLedger'));
const CeoWorldShell = lazy(loadCeoWorldShell);
const CeoExternalMeetingsPane = lazy(loadCeoExternalMeetings);
const CeoExternalLibraryPane = lazy(loadCeoExternalLibrary);
const CEOHomePane = lazy(loadCeoHomePane);
const CeoRoomStub = lazy(loadCeoRoomStub);
const CeoPanorama = lazy(loadCeoPanorama);
const CeoBrainShell = lazy(loadCeoBrainShell);
const CeoBrainStub = lazy(loadCeoBrainStub);
const CeoCompass = lazy(loadCeoCompass);
const CeoProjectAtlas = lazy(loadCeoProjectAtlas);
const CeoBoardroom = lazy(loadCeoBoardroom);
const CeoTower = lazy(loadCeoTower);
const CeoWarRoom = lazy(loadCeoWarRoom);
const CeoSandboxDetail = lazy(loadCeoSandboxDetail);
const CeoSituation = lazy(loadCeoSituation);
const CeoBalcony = lazy(loadCeoBalcony);
const CeoPlanningPage = lazy(loadCeoPlanningPage);

export const ceoRoutes = (
  <Route path="/ceo" element={<CeoWorldShell />}>
    <Route index element={<Navigate to="internal/ceo" replace />} />
    <Route path="external" element={<Navigate to="meetings" replace />} />
    <Route path="external/meetings" element={<CeoExternalMeetingsPane />} />
    <Route path="external/library/execution" element={<ExecutionLedger />} />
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
