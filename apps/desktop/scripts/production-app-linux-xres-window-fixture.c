#include <X11/Xlib.h>
#include <X11/Xatom.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
  Display *display = XOpenDisplay(NULL);
  if (!display) return 1;
  Window window = XCreateSimpleWindow(display, DefaultRootWindow(display), 10, 10, 100, 50, 0, 0, 0);
  if (argc > 1 && strcmp(argv[1], "spoof") == 0) {
    Atom property = XInternAtom(display, "_NET_WM_PID", False);
    unsigned long pid = 1;
    XChangeProperty(display, window, property, XA_CARDINAL, 32, PropModeReplace, (unsigned char *)&pid, 1);
  }
  XMapWindow(display, window);
  XSync(display, False);
  printf("%lu\n", window);
  fflush(stdout);
  if (argc > 1 && strcmp(argv[1], "destroy") == 0) {
    usleep(100000);
    XDestroyWindow(display, window);
    XSync(display, False);
    printf("destroyed\n");
    fflush(stdout);
  }
  sleep(5);
  XCloseDisplay(display);
  return 0;
}
