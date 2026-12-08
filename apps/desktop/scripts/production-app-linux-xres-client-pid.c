#include <X11/Xlib.h>
#include <X11/extensions/XRes.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

int main(int argc, char **argv) {
  if (argc != 2) return 2;
  errno = 0;
  if (argv[1][0] < '0' || argv[1][0] > '9') return 2;
  char *end = NULL;
  unsigned long xid = strtoul(argv[1], &end, 10);
  if (errno || !end || *end || xid == 0 || xid > UINT32_MAX) return 2;
  Display *display = XOpenDisplay(NULL);
  if (!display) return 1;
  int event_base, error_base;
  int result = 1;
  if (!XResQueryExtension(display, &event_base, &error_base)) goto done;
  int major = 1, minor = 2;
  if (!XResQueryVersion(display, &major, &minor) || major < 1 || (major == 1 && minor < 2)) goto done;
  XWindowAttributes attributes;
  if (!XGetWindowAttributes(display, (Window)xid, &attributes) || attributes.map_state != IsViewable) goto done;
  XResClientIdSpec spec = { .client = (XID)xid, .mask = XRES_CLIENT_ID_PID_MASK };
  long count = 0;
  XResClientIdValue *values = NULL;
  if (XResQueryClientIds(display, 1, &spec, &count, &values) != Success) goto done;
  if (count != 1 || !values || values[0].spec.mask != XRES_CLIENT_ID_PID_MASK ||
      values[0].length != (long)sizeof(uint32_t) || !values[0].value) {
    XResClientIdsDestroy(count, values);
    goto done;
  }
  pid_t pid = XResGetClientPid(&values[0]);
  XResClientIdsDestroy(count, values);
  if (pid <= 0) goto done;
  printf("%ld\n", (long)pid);
  result = 0;
done:
  XCloseDisplay(display);
  return result;
}
