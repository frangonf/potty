// Test build only. A complete line in the accessible screen must come back
// from the PTY. The literal marker does not occur in the input.
static int result = 1;
static gboolean timeout(gpointer data) {
    GtkWidget *win = data;
    GdkWindow *surface = gtk_widget_get_window(win);
    GdkPixbuf *shot = gdk_pixbuf_get_from_window(surface, 0, 0,
        gdk_window_get_width(surface), gdk_window_get_height(surface));
    if (shot) gdk_pixbuf_save(shot, "failed.png", "png", NULL, NULL);
    g_printerr("No PTY response in WebKit\n");
    gtk_main_quit();
    return G_SOURCE_REMOVE;
}
static void drive(WebKitWebView *view, WebKitLoadEvent event, gpointer data) {
    if (event != WEBKIT_LOAD_FINISHED) return;
    const char *js =
        "let sent=false; const timer=setInterval(()=>{"
        "const input=document.querySelector('textarea');"
        "const lines=document.querySelector('pre')?.textContent.split('\\n')||[];"
        "if (!sent&&input&&lines.some(l=>l.startsWith('potty$'))){"
        "sent=true;input.value=\"printf '\\\\nWINDOW_%s\\\\n' OK\";"
        "input.dispatchEvent(new Event('input'));"
        "input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter'}));}"
        "if(lines.includes('WINDOW_OK')){clearInterval(timer);"
        "setTimeout(()=>document.title='SMOKE_OK',400)}},100)";
    webkit_web_view_evaluate_javascript(view, js, -1, NULL, NULL, NULL, NULL, NULL);
}
static void inspect_window(WebKitWebView *view, GParamSpec *pspec, GtkWindow *window) {
    if (g_strcmp0(webkit_web_view_get_title(view), "SMOKE_OK")) return;
    GdkWindow *surface = gtk_widget_get_window(GTK_WIDGET(window));
    GdkPixbuf *shot = gdk_pixbuf_get_from_window(surface, 0, 0,
        gdk_window_get_width(surface), gdk_window_get_height(surface));
    if (shot && gdk_pixbuf_save(shot, "potty-desktop.png", "png", NULL, NULL))
        result = 0;
    gtk_main_quit();
}
