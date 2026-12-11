import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';

/** A notification chooses a workspace explicitly; membership is checked before switching. */
export function WorkspaceMeetingLink() {
  const {id}=useParams<{id:string}>(),[query]=useSearchParams(),navigate=useNavigate();
  const {loading,currentWorkspace,workspaces,switchWorkspace}=useAuth();
  const [error,setError]=useState(''),started=useRef(false);
  const target=query.get('workspaceId');
  useEffect(()=>{
    if(loading||started.current)return;
    if(!id||!target||!workspaces.some(w=>w.id===target)){setError('你尚未加入该会议所属工作区，无法查看。');return;}
    started.current=true;
    void (async()=>{
      try{if(currentWorkspace?.id!==target)await switchWorkspace(target);navigate('/meeting/'+encodeURIComponent(id)+'/a',{replace:true});}
      catch{setError('无法切换到会议所属工作区，请稍后重试。');}
    })();
  },[loading,currentWorkspace?.id,workspaces,switchWorkspace,navigate,id,target]);
  return <main style={{padding:32}} role="status">{error||'正在打开会议详情…'}</main>;
}
