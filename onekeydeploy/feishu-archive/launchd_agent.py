"""Install one of the archive's per-user jobs from a stable private directory."""
import argparse
import os
from pathlib import Path
import plistlib
import subprocess
import sys

SUPPORT = Path.home()/'Library/Application Support/content-pipeline/feishu-archive'

def install(name, command, interval, directory):
    if name not in ('sync', 'worker', 'publish'):
        raise ValueError('Unexpected archive service')
    label = 'com.contentpipeline.feishu-archive.' + name
    logs = directory/'logs'
    logs.mkdir(parents=True, exist_ok=True, mode=0o700)
    args = {'Label':label, 'ProgramArguments':command, 'WorkingDirectory':str(directory),
            'StartInterval':interval, 'RunAtLoad':True, 'Umask':0o077,
            'StandardOutPath':str(logs/(name+'.log')), 'StandardErrorPath':str(logs/(name+'.err'))}
    agents = Path.home()/'Library/LaunchAgents'
    agents.mkdir(parents=True, exist_ok=True)
    plist = agents/(label+'.plist')
    data = plistlib.dumps(args)
    domain = 'gui/'+str(os.getuid())
    active = subprocess.run(['launchctl','print',domain+'/'+label],capture_output=True).returncode == 0
    if active and plist.exists() and plist.read_bytes()==data:
        return
    if active:
        subprocess.run(['launchctl','bootout',domain+'/'+label],check=True)
    tmp = plist.with_suffix('.new')
    tmp.write_bytes(data)
    tmp.replace(plist)
    subprocess.run(['launchctl','bootstrap',domain,str(plist)],check=True)

if __name__ == '__main__':
    os.umask(0o077)
    p = argparse.ArgumentParser()
    p.add_argument('name',choices=['sync','worker','publish'])
    p.add_argument('interval',type=int)
    p.add_argument('directory',type=Path)
    p.add_argument('command',nargs='+')
    a=p.parse_args()
    if a.interval < 1 or not Path(a.command[0]).is_absolute():
        sys.exit('Expected a positive interval and absolute executable')
    install(a.name, a.command, a.interval, a.directory)
