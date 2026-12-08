import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function patchCancellation(root) {
  const path = join(root, 'src/libgit2/streams/socket.c')
  let source = await readFile(path, 'utf8')
  const replace = (before, after) => {
    if (source.split(before).length !== 2) throw new Error('Unexpected libgit2 socket source')
    source = source.replace(before, after)
  }
  const control = [
    '#include <time.h>',
    'static _Thread_local int (*holi_cancel_callback)(void *, int);',
    'static _Thread_local int holi_cleanup_depth;',
    'void git_socket_stream_holi_cleanup(int change) { holi_cleanup_depth += change; }',
    'static _Thread_local void *holi_cancel_payload;',
    'void git_socket_stream_set_holi_cancellation(int (*callback)(void *, int), void *payload) {',
    '  holi_cleanup_depth = 0;',
    '  holi_cancel_callback = callback;',
    '  holi_cancel_payload = payload;',
    '}',
    'static int holi_cancelled(void) {',
    '  if (!holi_cancel_callback || !holi_cancel_callback(holi_cancel_payload, holi_cleanup_depth > 0)) return 0;',
    '  git_error_set(GIT_ERROR_NET, "Git operation cancelled");',
    '  return GIT_EUSER;',
    '}',
    'static uint64_t holi_now(void) {',
    '  struct timespec time;',
    '  clock_gettime(CLOCK_MONOTONIC, &time);',
    '  return (uint64_t)time.tv_sec * 1000000000ULL + (uint64_t)time.tv_nsec;',
    '}',
    'static int holi_poll(struct pollfd *fd, int timeout) {',
    '  uint64_t deadline = timeout > 0 ? holi_now() + (uint64_t)timeout * 1000000ULL : 0;',
    '  int result, wait;',
    '  if (!holi_cancel_callback) return p_poll(fd, 1, timeout);',
    '  for (;;) {',
    '    uint64_t now;',
    '    if (holi_cancelled()) return GIT_EUSER;',
    '    wait = 50;',
    '    if (deadline) {',
    '      now = holi_now();',
    '      if (now >= deadline) return 0;',
    '      if (deadline - now < 50000000ULL) wait = (int)((deadline - now + 999999ULL) / 1000000ULL);',
    '    }',
    '    result = p_poll(fd, 1, wait);',
    '    if (result > 0) return result;',
    '    if (result < 0 && errno != EINTR) return result;',
    '  }',
    '}',
  ].join('\n')
  replace(
    'int git_socket_stream__connect_timeout = 0;',
    control + '\nint git_socket_stream__connect_timeout = 0;',
  )
  replace(
    'if (timeout && (error = set_nonblocking(socket)) < 0)',
    'if ((timeout || holi_cancel_callback) && (error = set_nonblocking(socket)) < 0)',
  )
  replace(
    'error = connect(socket, address, address_len);',
    'if (holi_cancelled()) return GIT_EUSER;\n\terror = connect(socket, address, address_len);',
  )
  replace(
    'error = p_poll(&fd, 1, timeout);',
    'error = holi_poll(&fd, timeout);\n\tif (error == GIT_EUSER) return error;',
  )
  replace(
    'if (error == GIT_TIMEOUT)\n\t\t\tbreak;',
    'if (error == GIT_TIMEOUT || error == GIT_EUSER)\n\t\t\tbreak;',
  )
  replace(
    'if (s == INVALID_SOCKET) {\n\t\tif (error == GIT_TIMEOUT)',
    'if (s == INVALID_SOCKET) {\n\t\tif (error == GIT_EUSER) goto done;\n\t\tif (error == GIT_TIMEOUT)',
  )
  replace(
    'if (st->parent.timeout && !st->parent.connect_timeout &&',
    'if ((holi_cancel_callback || (st->parent.timeout && !st->parent.connect_timeout)) &&',
  )
  replace('static ssize_t socket_write(', 'static ssize_t socket_write_uncancellable(')
  replace('static ssize_t socket_read(', 'static ssize_t socket_read_uncancellable(')
  const io = [
    'static ssize_t holi_socket_io(git_socket_stream *st, void *data, size_t len, int writing) {',
    '  struct pollfd fd;',
    '  ssize_t result;',
    '  int ready;',
    '  uint64_t deadline = st->parent.timeout > 0 ? holi_now() + (uint64_t)st->parent.timeout * 1000000ULL : 0;',
    '  for (;;) {',
    '    int timeout = 0;',
    '    if (holi_cancelled()) return GIT_EUSER;',
    '    result = writing ? p_send(st->s, data, len, 0) : p_recv(st->s, data, len, 0);',
    '    if (result >= 0) return result;',
    '    if (errno == EINTR) continue;',
    '    if (errno != EAGAIN && errno != EWOULDBLOCK) { net_set_error("socket operation failed"); return -1; }',
    '    fd.fd = st->s;',
    '    fd.events = writing ? POLLOUT : POLLIN;',
    '    fd.revents = 0;',
    '    if (deadline) {',
    '      uint64_t now = holi_now();',
    '      if (now >= deadline) { git_error_set(GIT_ERROR_NET, "socket operation timed out"); return GIT_TIMEOUT; }',
    '      timeout = (int)((deadline - now + 999999ULL) / 1000000ULL);',
    '    }',
    '    ready = holi_poll(&fd, timeout);',
    '    if (ready == GIT_EUSER) return ready;',
    '    if (ready == 0) { git_error_set(GIT_ERROR_NET, "socket operation timed out"); return GIT_TIMEOUT; }',
    '    if (ready < 0) { net_set_error("socket readiness failed"); return -1; }',
    '  }',
    '}',
    'static ssize_t socket_write(git_stream *stream, const char *data, size_t len, int flags) {',
    '  if (!holi_cancel_callback) return socket_write_uncancellable(stream, data, len, flags);',
    '  GIT_ASSERT(flags == 0);',
    '  return holi_socket_io((git_socket_stream *)stream, (void *)data, len, 1);',
    '}',
    'static ssize_t socket_read(git_stream *stream, void *data, size_t len) {',
    '  if (!holi_cancel_callback) return socket_read_uncancellable(stream, data, len);',
    '  return holi_socket_io((git_socket_stream *)stream, data, len, 0);',
    '}',
  ].join('\n')
  replace(
    'static int socket_close(git_stream *stream)',
    io + '\nstatic int socket_close(git_stream *stream)',
  )
  const streamHeader = join(root, 'src/libgit2/stream.h')
  const stream = await readFile(streamHeader, 'utf8')
  const close = 'return st->close(st);'
  if (stream.split(close).length !== 2) throw new Error('Unexpected libgit2 close wrapper')
  await writeFile(
    streamHeader,
    stream.replace(
      close,
      'int result;\n\tgit_socket_stream_holi_cleanup(1);\n\tresult = st->close(st);\n\tgit_socket_stream_holi_cleanup(-1);\n\treturn result;',
    ),
  )
  await writeFile(path, source)
  const header = join(root, 'include/git2/sys/stream.h')
  const contents = await readFile(header, 'utf8')
  const anchor = 'GIT_BEGIN_DECL'
  if (contents.split(anchor).length !== 2) throw new Error('Unexpected libgit2 stream header')
  await writeFile(
    header,
    contents.replace(
      anchor,
      anchor +
        '\nGIT_EXTERN(void) git_socket_stream_set_holi_cancellation(int (*callback)(void *, int), void *payload);\nGIT_EXTERN(void) git_socket_stream_holi_cleanup(int change);',
    ),
  )
}
