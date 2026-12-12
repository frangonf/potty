// Minimal Linux window. The short-lived launch link comes from a private pipe.
#include <stdio.h>
#include <webkit2/webkit2.h>
#ifdef POTTY_SMOKE
#include "../../testbench/desktop-smoke.h"
#else
static int result = 0;
#endif

static gboolean policy(WebKitWebView *view, WebKitPolicyDecision *decision,
                       WebKitPolicyDecisionType kind, gpointer initial_uri) {
    if (kind == WEBKIT_POLICY_DECISION_TYPE_RESPONSE) return FALSE;
    if (kind == WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION) {
        WebKitNavigationAction *action = webkit_navigation_policy_decision_get_navigation_action(
            WEBKIT_NAVIGATION_POLICY_DECISION(decision));
        const char *uri = webkit_uri_request_get_uri(webkit_navigation_action_get_request(action));
        if (g_strcmp0(uri, initial_uri) == 0) return FALSE;
    }
    webkit_policy_decision_ignore(decision);
    return TRUE;
}

static void title_changed(WebKitWebView *view, GParamSpec *spec, GtkWindow *window) {
    const char *title = webkit_web_view_get_title(view);
    gtk_window_set_title(window, title ? title : "Potty");
}

int main(int argc, char **argv) {
    char uri[128];
    if (!fgets(uri, sizeof(uri), stdin)) return 2;
    g_strchomp(uri);
    if (!g_regex_match_simple("^http://127\\.0\\.0\\.1:[0-9]{1,5}/#[A-Za-z0-9_-]{43}$",
                              uri, 0, 0)) return 2;
    g_set_application_name("Potty");
    if (!gtk_init_check(&argc, &argv)) {
        g_printerr("Desktop display unavailable. Use potty web or potty shell.\n");
        return 2;
    }
    GtkWidget *window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_default_size(GTK_WINDOW(window), 1080, 700);
    gtk_window_set_title(GTK_WINDOW(window), "Potty");
    WebKitWebContext *context = webkit_web_context_new_ephemeral();
    webkit_website_data_manager_set_network_proxy_settings(
        webkit_web_context_get_website_data_manager(context),
        WEBKIT_NETWORK_PROXY_MODE_NO_PROXY, NULL);
    WebKitWebView *view = WEBKIT_WEB_VIEW(webkit_web_view_new_with_context(context));
    g_object_unref(context);
    gtk_container_add(GTK_CONTAINER(window), GTK_WIDGET(view));
    g_signal_connect(window, "destroy", G_CALLBACK(gtk_main_quit), NULL);
    g_signal_connect(view, "decide-policy", G_CALLBACK(policy), uri);
    g_signal_connect(view, "notify::title", G_CALLBACK(title_changed), window);
    g_signal_connect(view, "context-menu", G_CALLBACK(gtk_true), NULL);
#ifdef POTTY_SMOKE
    webkit_settings_set_enable_write_console_messages_to_stdout(webkit_web_view_get_settings(view), TRUE);
    g_timeout_add_seconds(12, timeout, window);
    g_signal_connect(view, "load-changed", G_CALLBACK(drive), NULL);
    g_signal_connect(view, "notify::title", G_CALLBACK(inspect_window), window);
#endif
    gtk_widget_show_all(window);
    webkit_web_view_load_uri(view, uri);
    gtk_main();
    return result;
}
