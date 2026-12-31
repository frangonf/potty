// Test build only. Check both the accessible PTY output and the displayed
// canvas. No complete marker occurs in the input.
static int result = 1;
static gboolean timeout(gpointer data) {
    GtkWidget *win = data;
    GdkWindow *surface = gtk_widget_get_window(win);
    GdkPixbuf *shot = gdk_pixbuf_get_from_window(surface, 0, 0,
        gdk_window_get_width(surface), gdk_window_get_height(surface));
    if (shot) gdk_pixbuf_save(shot, "failed.png", "png", NULL, NULL);
    g_printerr("WebKit shell or pane check timed out\n");
    gtk_main_quit();
    return G_SOURCE_REMOVE;
}
static void drive(WebKitWebView *view, WebKitLoadEvent event, gpointer data) {
    if (event != WEBKIT_LOAD_FINISHED) return;
    const char *js =
        "let stage=0; const timer=setInterval(()=>{"
        "const input=document.querySelector('textarea');"
        "if(!input||document.activeElement!==input)return;"
        "const lines=document.querySelector('pre')?.textContent.split('\\n')||[];"
        "const active=name=>lines.some(l=>l.startsWith('Active: '+name));"
        "const key=(key,code,ctrlKey=false)=>{for(const t of ['keydown','keyup'])"
        "input.dispatchEvent(new KeyboardEvent(t,{key,code,ctrlKey}))};"
        "const send=text=>{input.value=text;input.dispatchEvent(new Event('input'));"
        "key('Enter','Enter')};"
        "const pink=x=>{const c=document.querySelector('potty-terminal canvas');"
        "return c?.clientWidth>0&&c.getContext('2d').getImageData("
        "c.width*x,c.height*.2,1,1).data.join()==='255,0,255,255'};"
        "if(stage===0&&lines.some(l=>l.startsWith('potty$'))){"
        "stage++;send(\"printf '\\\\nWINDOW_%s\\\\n' OK\")}"
        "else if(stage===1&&lines.includes('WINDOW_OK')){"
        "stage++;send('./node potty.mjs panes --kitty --terminal-browser "
        "\"$PWD/terminal-browser\" && printf \"\\\\nOUTER_%s\\\\n\" OK')}"
        "else if(stage===2&&active('Shell')&&lines.some(l=>l.startsWith('potty$'))){"
        "stage++;send('terminal-browser --split right')}"
        "else if(stage===3&&active('Browser')&&pink(.65)&&!pink(.25)){"
        "stage++;setTimeout(()=>document.title='SMOKE_PANES',200)}"
        "else if(stage===4&&window.paneCaptured){stage++;send('close')}"
        "else if(stage===5&&active('Shell')&&!pink(.65)){"
        "stage++;send(\"printf '\\\\nINNER_%s\\\\n' OK\")}"
        "else if(stage===6&&lines.includes('INNER_OK')){"
        "stage++;key(']','BracketRight',true)}"
        "else if(stage===7&&lines.includes('OUTER_OK')&&!pink(.65)){"
        "stage++;send(\"printf '\\\\nAFTER_%s\\\\n' OK\")}"
        "else if(stage===8&&lines.includes('AFTER_OK')){clearInterval(timer);"
        "setTimeout(()=>document.title='SMOKE_OK',400)}},100)";
    webkit_web_view_evaluate_javascript(view, js, -1, NULL, NULL, NULL, NULL, NULL);
}
static void inspect_window(WebKitWebView *view, GParamSpec *pspec, GtkWindow *window) {
    const char *title = webkit_web_view_get_title(view);
    gboolean split = !g_strcmp0(title, "SMOKE_PANES");
    if (!split && g_strcmp0(title, "SMOKE_OK")) return;
    GdkWindow *surface = gtk_widget_get_window(GTK_WIDGET(window));
    GdkPixbuf *shot = gdk_pixbuf_get_from_window(surface, 0, 0,
        gdk_window_get_width(surface), gdk_window_get_height(surface));
    const char *file = split ? "potty-desktop-panes.png" : "potty-desktop.png";
    gboolean saved = shot && gdk_pixbuf_save(shot, file, "png", NULL, NULL);
    if (shot) g_object_unref(shot);
    if (split && saved) {
        webkit_web_view_evaluate_javascript(view, "window.paneCaptured=true",
                                           -1, NULL, NULL, NULL, NULL, NULL);
        return;
    }
    if (saved) result = 0;
    gtk_main_quit();
}
