// Display exactly one Xvfb screen in the *guest*. X11, XTEST and all input
// devices below belong to that same offline guest. No host display protocol.
#include <X11/XWDFile.h>
#include <X11/Xlib.h>
#include <X11/extensions/XTest.h>
#include <X11/extensions/Xdamage.h>
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/fb.h>
#include <linux/input.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

enum { WIDTH = 800, HEIGHT = 450, BYTES = WIDTH * HEIGHT * 4 };

static void fail(const char *item) {
  fprintf(stderr, "Palette display unavailable: %s\n", item);
  exit(1);
}

static void *framebuffer(void) {
  int fd = open("/dev/fb0", O_RDWR);
  struct fb_fix_screeninfo fixed;
  struct fb_var_screeninfo mode;
  if (fd < 0 || ioctl(fd, FBIOGET_FSCREENINFO, &fixed) ||
      ioctl(fd, FBIOGET_VSCREENINFO, &mode) || mode.xres != WIDTH ||
      mode.yres != HEIGHT || fixed.line_length != WIDTH * 4 ||
      fixed.smem_len < BYTES || mode.bits_per_pixel != 32 ||
      mode.red.offset != 16 || mode.green.offset != 8 || mode.blue.offset != 0)
    fail("framebuffer");
  void *screen = mmap(NULL, BYTES, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  if (screen == MAP_FAILED)
    fail("framebuffer map");
  return screen;
}

// -fbdir stores an XWD header and colour table before the live pixels.
// Header fields are big-endian even on little-endian Linux.
static const void *screen(void) {
  int fd = open("/tmp/xvfb/Xvfb_screen0", O_RDONLY | O_NOFOLLOW);
  struct stat st;
  if (fd < 0 || fstat(fd, &st) || !S_ISREG(st.st_mode) || st.st_size < BYTES ||
      st.st_size > BYTES + 65536)
    fail("Xvfb screen");
  const XWDFileHeader *h = mmap(NULL, st.st_size, PROT_READ, MAP_SHARED, fd, 0);
  if (h == MAP_FAILED)
    fail("Xvfb map");
  size_t offset =
      ntohl(h->header_size) + (size_t)ntohl(h->ncolors) * sz_XWDColor;
  if (offset + BYTES != (size_t)st.st_size ||
      ntohl(h->file_version) != XWD_FILE_VERSION ||
      ntohl(h->pixmap_width) != WIDTH || ntohl(h->pixmap_height) != HEIGHT ||
      ntohl(h->bits_per_pixel) != 32 || ntohl(h->bytes_per_line) != 4 * WIDTH ||
      ntohl(h->byte_order) != LSBFirst || ntohl(h->red_mask) != 0xff0000 ||
      ntohl(h->green_mask) != 0xff00 || ntohl(h->blue_mask) != 0xff)
    fail("Xvfb format");
  return (const uint8_t *)h + offset;
}

static void input(Display *d, int fd, int tablet) {
  static int x, y;
  struct input_event e;
  while (read(fd, &e, sizeof e) == sizeof e) {
    // Xvfb's evdev keymap starts at X keycode 8.
    if (!tablet && e.type == EV_KEY && e.code <= 247 && e.value != 2)
      XTestFakeKeyEvent(d, e.code + 8, e.value, CurrentTime);
    if (!tablet)
      continue;
    if (e.type == EV_ABS && e.code == ABS_X)
      x = e.value;
    if (e.type == EV_ABS && e.code == ABS_Y)
      y = e.value;
    if (e.type == EV_SYN && e.code == SYN_REPORT)
      XTestFakeMotionEvent(d, 0, x * (WIDTH - 1) / 32767,
                           y * (HEIGHT - 1) / 32767, CurrentTime);
    if (e.type == EV_KEY && e.code == BTN_LEFT)
      XTestFakeButtonEvent(d, 1, e.value, CurrentTime);
  }
  if (errno != EAGAIN)
    fail("input");
}

static long now(void) {
  struct timespec t;
  if (clock_gettime(CLOCK_MONOTONIC, &t))
    fail("clock");
  return t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

int main(void) {
  void *dst = framebuffer();
  const void *src = screen();
  Display *d = XOpenDisplay(":49");
  int base, error, major, minor;
  if (!d || !XTestQueryExtension(d, &base, &error, &major, &minor) ||
      !XDamageQueryExtension(d, &base, &error))
    fail("X11 extensions");
  Damage damage = XDamageCreate(d, DefaultRootWindow(d), XDamageReportNonEmpty);
  struct pollfd fds[] = {
      {ConnectionNumber(d), POLLIN, 0},
      {open("/dev/input/event0", O_RDONLY | O_NONBLOCK), POLLIN, 0},
      {open("/dev/input/event2", O_RDONLY | O_NONBLOCK), POLLIN, 0},
  };
  if (fds[1].fd < 0 || fds[2].fd < 0)
    fail("evdev");
  long next = 0;
  int dirty = 1;
  for (;;) {
    // Block when idle and collapse consecutive damage events. Keep evdev
    // responsive while the compositor waits for its next display slot.
    while (XPending(d)) {
      XEvent event;
      XNextEvent(d, &event);
      if (event.type == base + XDamageNotify)
        dirty = 1;
    }
    long delay = next - now();
    if (dirty && delay <= 0) {
      XDamageSubtract(d, damage, None, None);
      XSync(d, False);
      memcpy(dst, src, BYTES);
      if (write(STDOUT_FILENO, ".", 1) != 1)
        fail("notify");
      dirty = 0;
      next = now() + 24;
      continue;
    }
    if (poll(fds, 3, dirty ? (int)delay : -1) < 0) {
      if (errno == EINTR)
        continue;
      fail("poll");
    }
    for (int i = 0; i < 3; i++) {
      if (fds[i].revents & (POLLHUP | POLLERR | POLLNVAL))
        fail("device lost");
      if (i && (fds[i].revents & POLLIN))
        input(d, fds[i].fd, i == 2);
    }
    XFlush(d);
  }
}
