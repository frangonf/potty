// Two GTK3 processes share a guest-only, bounded Unix socket. The mixer sends
// colours to the swatches and each swatch can send a colour back for editing.
#include <glib-unix.h>
#include <gtk/gtk.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

static int channel;
static gboolean syncing, swatches;
static unsigned count;
static GtkWidget *entry, *save, *preview, *scales[3], *cards[4], *caption;
static uint32_t colour = 0x267568,
                samples[4] = {0xdf7957, 0xf4cc72, 0x71bfaf, 0x465888};
static GtkCssProvider *fills[4];

static const char theme[] =
    "* {font: 14px 'DejaVu Sans'; color: #233937;}"
    "window {background: #faf9f5;}"
    "button, entry {background-image: none; background-color: white;"
    "border: 1px solid #bdcbc6; border-radius: 6px; box-shadow: none; "
    "text-shadow: none;}"
    "button:active {border-color: #1c423e;}"
    "button:disabled, button:disabled label {color: #bbc9c6;}"
    "entry {font: bold 16px 'DejaVu Sans Mono';}"
    "entry:focus {border: 2px solid #258c75;}"
    "scale {padding: 8px;}"
    "scale highlight {background: #297467;}"
    "#sample {border-radius: 8px; font: bold 22px 'DejaVu Sans Mono';}"
    "#save {background-color: #19534d; border: 0;}"
    "#save label {color: white; font-weight: bold;}"
    "#save:disabled label {color: #bbc9c6;}"
    "#swatch label {font: bold 15px 'DejaVu Sans Mono';}";

static GtkWidget *add(GtkWidget *parent, GtkWidget *child, gboolean expand) {
  gtk_box_pack_start(GTK_BOX(parent), child, expand, expand, 0);
  return child;
}

static void style(GtkWidget *window) {
  GtkCssProvider *css = gtk_css_provider_new();
  gtk_css_provider_load_from_data(css, theme, -1, NULL);
  gtk_style_context_add_provider_for_screen(
      gtk_widget_get_screen(window), GTK_STYLE_PROVIDER(css),
      GTK_STYLE_PROVIDER_PRIORITY_APPLICATION);
  g_object_unref(css);
}

static void fill(unsigned index, GtkWidget *widget, uint32_t rgb) {
  if (!fills[index]) {
    fills[index] = gtk_css_provider_new();
    gtk_style_context_add_provider(gtk_widget_get_style_context(widget),
                                   GTK_STYLE_PROVIDER(fills[index]),
                                   GTK_STYLE_PROVIDER_PRIORITY_APPLICATION + 1);
    if (GTK_IS_BUTTON(widget))
      gtk_style_context_add_provider(
          gtk_widget_get_style_context(gtk_bin_get_child(GTK_BIN(widget))),
          GTK_STYLE_PROVIDER(fills[index]),
          GTK_STYLE_PROVIDER_PRIORITY_APPLICATION + 1);
  }
  // Choose whichever of white or black has higher relative contrast.
  const unsigned channels[] = {rgb >> 16, (rgb >> 8) & 255, rgb & 255};
  double luminance = 0;
  static const double weights[] = {0.2126, 0.7152, 0.0722};
  for (unsigned i = 0; i < 3; i++) {
    double c = channels[i] / 255.0;
    luminance +=
        weights[i] * (c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4));
  }
  char css[96];
  snprintf(css, sizeof css, "* {background-color: #%06X; color: %s;}", rgb,
           luminance > 0.179 ? "black" : "white");
  gtk_css_provider_load_from_data(fills[index], css, -1, NULL);
}

static void set_colour(uint32_t rgb, gboolean from_entry) {
  syncing = TRUE;
  colour = rgb;
  char hex[8];
  snprintf(hex, sizeof hex, "#%06X", rgb);
  if (!from_entry)
    gtk_entry_set_text(GTK_ENTRY(entry), hex + 1);
  gtk_label_set_text(GTK_LABEL(preview), hex);
  fill(0, preview, rgb);
  for (unsigned i = 0; i < 3; i++)
    gtk_range_set_value(GTK_RANGE(scales[i]), (rgb >> (16 - 8 * i)) & 255);
  gtk_widget_set_sensitive(save, TRUE);
  syncing = FALSE;
  fprintf(stderr, "mix:%d:%s\n", getpid(), hex);
}

static void entered(GtkEntry *field, gpointer data) {
  (void)data;
  if (syncing)
    return;
  const char *text = gtk_entry_get_text(field);
  if (*text == '#')
    text++;
  if (strlen(text) == 6 && strspn(text, "0123456789ABCDEFabcdef") == 6)
    set_colour(strtoul(text, NULL, 16), TRUE);
  else {
    gtk_widget_set_sensitive(save, FALSE);
    gtk_label_set_text(GTK_LABEL(preview), "6 hex digits");
    fprintf(stderr, "mix:%d:invalid\n", getpid());
  }
}

static void slide(GtkRange *scale, gpointer data) {
  (void)scale;
  (void)data;
  if (syncing)
    return;
  uint32_t rgb = 0;
  for (unsigned i = 0; i < 3; i++)
    rgb = (rgb << 8) | (unsigned)gtk_range_get_value(GTK_RANGE(scales[i]));
  set_colour(rgb, FALSE);
}

static void send_colour(GtkWidget *widget, gpointer data) {
  (void)widget;
  if (!swatches && !gtk_widget_get_sensitive(save))
    return;
  uint32_t rgb = swatches ? samples[GPOINTER_TO_UINT(data)] : colour;
  if (send(channel, &rgb, sizeof rgb, MSG_NOSIGNAL) != sizeof rgb)
    gtk_main_quit();
}

static void show_cards(void) {
  for (unsigned i = 0; i < 4; i++) {
    char label[32];
    snprintf(label, sizeof label, "#%06X    %s", samples[i],
             i < count ? "Saved" : "Preset");
    gtk_label_set_text(GTK_LABEL(gtk_bin_get_child(GTK_BIN(cards[i]))), label);
    fill(i, cards[i], samples[i]);
  }
  gtk_label_set_text(GTK_LABEL(caption), count == 4
                                             ? "Next save replaces the oldest"
                                             : "Choose a colour to edit it");
  fprintf(stderr, "cards:%d:%u\n", getpid(), count);
}

static gboolean receive(gint fd, GIOCondition condition, gpointer data) {
  (void)data;
  uint32_t rgb;
  if (!(condition & G_IO_IN) || recv(fd, &rgb, sizeof rgb, 0) != sizeof rgb ||
      rgb > 0xffffff) {
    gtk_main_quit();
    return G_SOURCE_REMOVE;
  }
  if (swatches) {
    memmove(samples + 1, samples, 3 * sizeof rgb);
    samples[0] = rgb;
    if (count < 4)
      count++;
    show_cards();
  } else
    set_colour(rgb, FALSE);
  return G_SOURCE_CONTINUE;
}

static void palette(GtkWidget *box) {
  caption = add(box, gtk_label_new(NULL), FALSE);
  for (unsigned i = 0; i < 4; i++) {
    cards[i] = add(box, gtk_button_new_with_label(""), TRUE);
    gtk_widget_set_name(cards[i], "swatch");
    g_signal_connect(cards[i], "clicked", G_CALLBACK(send_colour),
                     GUINT_TO_POINTER(i));
  }
  show_cards();
}

static void mixer(GtkWidget *box) {
  preview = add(box, gtk_label_new(NULL), TRUE);
  gtk_widget_set_size_request(preview, -1, 65);
  gtk_widget_set_name(preview, "sample");
  GtkWidget *row = add(box, gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 12), FALSE);
  add(row, gtk_label_new("Hex"), FALSE);
  entry = add(row, gtk_entry_new(), TRUE);
  gtk_entry_set_max_length(GTK_ENTRY(entry), 7);
  g_signal_connect(entry, "changed", G_CALLBACK(entered), NULL);
  g_signal_connect(entry, "activate", G_CALLBACK(send_colour), NULL);
  const char *channels[] = {"R", "G", "B"};
  for (unsigned i = 0; i < 3; i++) {
    GtkWidget *line =
        add(box, gtk_box_new(GTK_ORIENTATION_HORIZONTAL, 10), FALSE);
    add(line, gtk_label_new(channels[i]), FALSE);
    scales[i] = add(
        line, gtk_scale_new_with_range(GTK_ORIENTATION_HORIZONTAL, 0, 255, 1),
        TRUE);
    gtk_scale_set_value_pos(GTK_SCALE(scales[i]), GTK_POS_RIGHT);
    g_signal_connect(scales[i], "value-changed", G_CALLBACK(slide), NULL);
  }
  save = add(box, gtk_button_new_with_label("Save swatch"), FALSE);
  gtk_widget_set_name(save, "save");
  g_signal_connect(save, "clicked", G_CALLBACK(send_colour), NULL);
  set_colour(colour, FALSE);
}

int main(int argc, char **argv) {
  int sockets[2];
  if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_NONBLOCK | SOCK_CLOEXEC, 0,
                 sockets))
    return 1;
  // Fork before GTK or Xlib initializes. Closing either client ends the pair.
  pid_t child = fork();
  if (child < 0)
    return 1;
  swatches = child == 0;
  close(sockets[!swatches]);
  channel = sockets[swatches];
  gtk_init(&argc, &argv);
  g_object_set(gtk_settings_get_default(), "gtk-cursor-blink", FALSE,
               "gtk-enable-animations", FALSE, NULL);
  GtkWidget *window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
  style(window);
  gtk_window_set_title(GTK_WINDOW(window),
                       swatches ? "Swatches" : "Colour mixer");
  gtk_window_set_default_size(GTK_WINDOW(window), swatches ? 335 : 350,
                              swatches ? 280 : 320);
  gtk_window_move(GTK_WINDOW(window), swatches ? 422 : 30, swatches ? 68 : 32);
  GtkWidget *box = gtk_box_new(GTK_ORIENTATION_VERTICAL, 10);
  gtk_container_set_border_width(GTK_CONTAINER(box), 18);
  gtk_container_add(GTK_CONTAINER(window), box);
  if (swatches)
    palette(box);
  else
    mixer(box);
  g_signal_connect(window, "destroy", G_CALLBACK(gtk_main_quit), NULL);
  g_unix_fd_add(channel, G_IO_IN | G_IO_HUP | G_IO_ERR, receive, NULL);
  gtk_widget_show_all(window);
  gtk_main();
  close(channel);
  return 0;
}
