"""Forced SSH command on VM46: byte stream to the Mac mini's existing loopback SSH tunnel."""
import os
import socket
import sys
import threading

with socket.create_connection(('127.0.0.1',2222),timeout=10) as conn:
    conn.settimeout(None)
    def upload():
        try:
            for chunk in iter(lambda:os.read(0,65536),b''):
                conn.sendall(chunk)
        finally:
            conn.shutdown(socket.SHUT_WR)
    threading.Thread(target=upload,daemon=True).start()
    for chunk in iter(lambda:conn.recv(65536),b''):
        sys.stdout.buffer.write(chunk)
        sys.stdout.buffer.flush()
