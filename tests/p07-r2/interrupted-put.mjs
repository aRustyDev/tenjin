import http from 'node:http';
import https from 'node:https';

// Flush part of a declared larger body to the socket, then close the request
// before sending its remainder. Never expose the signed URL in errors.
export async function interruptedPut(url, headers = {}, { declared = 8 * 1024 * 1024, partial = 1024 * 1024, delay = 250 } = {}) {
  if (partial <= 0 || partial >= declared) throw Error('Invalid interruption sizes');
  const destination = new URL(url);
  const transport = destination.protocol === 'https:' ? https : destination.protocol === 'http:' ? http : null;
  if (!transport) throw Error('Unsupported upload scheme');
  return new Promise((resolve, reject) => {
    let intentionallyClosed = false;
    let baseline = 0;
    const request = transport.request(destination, {
      method: 'PUT', headers: { ...headers, 'content-length': String(declared) },
    });
    const deadline = setTimeout(() => request.destroy(Error('Interruption timed out')), 15000);
    request.on('socket', socket => {
      baseline = socket.bytesWritten;
    });
    request.on('response', response => {
      response.resume();
      clearTimeout(deadline);
      reject(Error('Upload responded before interruption'));
    });
    request.on('error', () => {
      clearTimeout(deadline);
      if (intentionallyClosed) resolve({ bytesFlushed: partial, declared });
      else reject(Error('Upload failed before the planned interruption'));
    });
    request.write(Buffer.alloc(partial, 0x61), error => {
      if (error) return;
      setTimeout(() => {
        if (!request.socket || request.socket.bytesWritten - baseline < partial) {
          request.destroy(Error('Partial body did not reach the socket'));
          return;
        }
        intentionallyClosed = true;
        request.destroy(Error('Intentional mid-transfer interruption'));
      }, delay);
    });
  });
}
