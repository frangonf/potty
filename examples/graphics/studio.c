// ARM64 Linux guest. Mosaic draws through SDL, scope uses the raw framebuffer.
// No display server, host filesystem or network. Input comes only from evdev.
#include <SDL3/SDL.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/fb.h>
#include <linux/input.h>
#include <math.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <unistd.h>

static int fb = -1, width, height, pitch;
static size_t mapped;
static uint32_t *pixels;
static SDL_Surface *surface;
static bool scope, held, paused;

static void fail(const char *what) {
  perror(what);
  exit(1);
}

static void display(void) {
  // kwfb takes the new mode on first open. Keep the document in guest RAM.
  if (fb >= 0) {
    if (surface) SDL_DestroySurface(surface);
    if (munmap(pixels, mapped) || close(fb)) fail("close display");
  }
  fb = open("/dev/fb0", O_RDWR);
  struct fb_fix_screeninfo fixed;
  struct fb_var_screeninfo mode;
  if (fb < 0 || ioctl(fb, FBIOGET_FSCREENINFO, &fixed) ||
      ioctl(fb, FBIOGET_VSCREENINFO, &mode))
    fail("open framebuffer");
  // Bound the device's dimensions before using them as a mapping size.
  if (mode.bits_per_pixel != 32 || mode.red.offset != 16 ||
      mode.green.offset != 8 || mode.blue.offset != 0 ||
      mode.xres < 320 || mode.yres < 180 || mode.xres > 800 || mode.yres > 450 ||
      fixed.line_length < mode.xres * 4 || fixed.line_length > 4096 ||
      fixed.smem_len < (size_t)fixed.line_length * mode.yres) {
    fputs("Unexpected framebuffer mode\n", stderr);
    exit(1);
  }
  width = mode.xres;
  height = mode.yres;
  pitch = fixed.line_length;
  mapped = (size_t)fixed.line_length * mode.yres;
  pixels = mmap(NULL, mapped, PROT_READ | PROT_WRITE, MAP_SHARED, fb, 0);
  if (pixels == MAP_FAILED) fail("map framebuffer");
  if (!scope) {
    surface = SDL_CreateSurfaceFrom(width, height, SDL_PIXELFORMAT_XRGB8888, pixels, pitch);
    if (!surface) {
      fprintf(stderr, "SDL surface: %s\n", SDL_GetError());
      exit(1);
    }
  }
}

enum { COLS = 32, ROWS = 16, SWATCHES = 8 };
static const uint32_t palette[] = {
  0x151d27, 0xff784f, 0x41dbbb, 0xffcf56, 0x81adff, 0xce89fa, 0xf14771, 0xf6f4e3
};
static uint8_t art[ROWS][COLS];
static int ink = 1, col = 15, row = 8;

static void rect(int x, int y, int w, int h, uint32_t color) {
  SDL_Rect area = {x, y, w, h};
  if (!SDL_FillSurfaceRect(surface, &area, color)) {
    fprintf(stderr, "SDL fill: %s\n", SDL_GetError());
    exit(1);
  }
}

static void mosaic(void) {
  // Discrete cells keep edits identical at both resolutions.
  int s = width / COLS;
  rect(0, 0, width, height, 0x293649);
  for (int y = 0; y < ROWS; y++)
    for (int x = 0; x < COLS; x++)
      rect(x*s, y*s, s-1, s-1, palette[art[y][x]]);
  int ix = col*s, iy = row*s;
  rect(ix, iy, s-1, 2, 0xffffff);
  rect(ix, iy+s-3, s-1, 2, 0xffffff);
  rect(ix, iy, 2, s-1, 0xffffff);
  rect(ix+s-3, iy, 2, s-1, 0xffffff);

  int slot = width / SWATCHES;
  for (int i = 0; i < SWATCHES; i++) {
    int index = (i+1) % SWATCHES;
    int x = i*slot, y = ROWS*s;
    if (index == ink) rect(x, y, slot, 2*s, 0xffffff);
    rect(x+3, y+3, slot-6, 2*s-6, palette[index]);
  }
}

// Draw an animated reference signal and harmonic directly into /dev/fb0.
static int gain = 65, frequency = 3;
static double phase;

static void signal_plot(void) {
  int stride = pitch/4;
  for (int y = 0; y < height; y++) {
    uint32_t *line = pixels + y*stride;
    for (int x = 0; x < width; x++)
      line[x] = y == height/2 ? 0x486778 :
        (x%(width/16) == 0 || y%(height/9) == 0) ? 0x233541 : 0x101a22;
  }
  for (int trace = 0; trace < 2; trace++) {
    int previous = 0;
    for (int x = 0; x < width; x++) {
      double t = (6.28318530718*frequency*x)/width + phase;
      double sample = trace ? sin(t)+0.23*sin(3*t-phase) : 0.6*cos(2*t);
      int y = height/2 + (int)(sample*gain*height/256);
      if (!x) previous = y;
      int low = y < previous ? y : previous;
      int high = y > previous ? y : previous;
      for (int yy = low-1; yy <= high+1; yy++)
        pixels[yy*stride+x] = trace ? 0x41dbbb : 0x81adff;
      previous = y;
    }
  }
  for (int y = 6; y < 24; y++)
    for (int x = 6; x < 28; x++)
      pixels[y*stride+x] = paused ? 0xff784f : 0x41dbbb;
  if (!paused) phase += 0.08;
}

static int clamp(int n, int max) {
  return n < 0 ? 0 : n > max ? max : n;
}

static void key(int code) {
  int dx = (code == KEY_RIGHT) - (code == KEY_LEFT);
  int dy = (code == KEY_DOWN) - (code == KEY_UP);
  if (scope) {
    frequency = 1 + clamp(frequency - 1 + dx, 8);
    gain = clamp(gain - dy*5, 96);
    if (code == KEY_SPACE) paused = !paused;
  } else {
    col = clamp(col + dx, COLS-1);
    row = clamp(row + dy, ROWS-1);
    if (code >= KEY_1 && code <= KEY_7) ink = code - KEY_1 + 1;
    if (code == KEY_0) ink = 0;
    if (code == KEY_SPACE) art[row][col] = ink;
    if (code == KEY_C) memset(art, 0, sizeof(art));
  }
}

static void tablet(struct input_event e) {
  static int x, y;
  if (e.type == EV_ABS && e.code == ABS_X) x = clamp(e.value, 32767);
  if (e.type == EV_ABS && e.code == ABS_Y) y = clamp(e.value, 32767);
  if (e.type == EV_KEY && e.code == BTN_LEFT) held = e.value != 0;
  if (e.type != EV_SYN || e.code != SYN_REPORT || !held) return;
  if (scope) {
    gain = 96 - y * 96 / 32767;
    frequency = 1 + x * 9 / 32768;
  } else {
    int r = y * (ROWS+2) / 32768;
    if (r >= ROWS) ink = (x * SWATCHES / 32768 + 1) % SWATCHES;
    else {
      col = x * COLS / 32768;
      row = r;
      art[row][col] = ink;
    }
  }
}

int main(int argc, char **argv) {
  if (argc != 2 || (strcmp(argv[1], "scope") && strcmp(argv[1], "mosaic"))) return 2;
  scope = !strcmp(argv[1], "scope");
  if (!scope) {
    // An editable paper boat.
    for (int y = 0; y < 6; y++) {
      for (int x = 0; x <= y; x++) art[3+y][15-x] = 7;
      for (int x = 1; x <= y; x++) art[3+y][15+x] = 3;
    }
    for (int y = 0; y < 3; y++)
      for (int x = 8+y; x < 24-y; x++) art[9+y][x] = y == 0 ? 1 : 6;
    for (int x = 6; x < 26; x++) art[13][x] = 2;
  }
  struct pollfd fds[] = {
    {STDIN_FILENO, POLLIN, 0},
    {open("/dev/input/event0", O_RDONLY), POLLIN, 0},
    {open("/dev/input/event2", O_RDONLY), POLLIN, 0}
  };
  if (fds[1].fd < 0 || fds[2].fd < 0) fail("open evdev");
  display();
  bool dirty = true, credit = true, resize = false;
  while (true) {
    if (credit && dirty) {
      // Reopen only after the previous frame has been consumed.
      if (resize) {
        display();
        resize = false;
      }
      if (scope) signal_plot();
      else mosaic();
      // One frame at a time. Never modify pixels during a browser read.
      if (write(STDOUT_FILENO, "f", 1) != 1) return 1;
      credit = dirty = false;
    }
    int result = poll(fds, 3, credit && scope && !paused ? 45 : -1);
    if (result < 0 && errno == EINTR) continue;
    if (result < 0) fail("poll");
    if (!result) dirty = true;
    if (fds[0].revents) {
      char cmd;
      if (read(STDIN_FILENO, &cmd, 1) != 1) return 0;
      if (cmd == 'r') resize = dirty = true;
      if (cmd == 'n') credit = true;
    }
    for (int i = 1; i < 3; i++) {
      if (!fds[i].revents) continue;
      struct input_event events[32];
      ssize_t n = read(fds[i].fd, events, sizeof(events));
      if (n <= 0) fail("read evdev");
      for (size_t j = 0; j < (size_t)n / sizeof(events[0]); j++) {
        struct input_event e = events[j];
        if (i == 2) tablet(e);
        else if (e.type == EV_KEY && e.value == 1) key(e.code);
      }
      dirty = true;
    }
  }
}
