"""Native app window (pywebview on the system WebView2 runtime) with what sawa needs from it:

- microphone / camera permission granted automatically, but only for our own local UI origin
- screen capture without the browser's "pick a screen" dialog (the user starts sharing with our own button)
"""
import os

import webview
from webview.platforms import edgechromium

_extra_args = []
_allowed_origins = []


def configure(extra_browser_args=(), allowed_origins=()):
    _extra_args[:] = list(extra_browser_args)
    _allowed_origins[:] = list(allowed_origins)
    # WebView2 reads this variable when it creates the browser process and it takes precedence over the
    # arguments pywebview sets in code, so everything we need goes here.
    os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = " ".join(
        ["--disable-features=ElasticOverscroll", "--auto-select-desktop-capture-source=\"Entire screen\""] + _extra_args)


_orig_ready = edgechromium.EdgeChrome.on_webview_ready


def _ready(self, sender, args):
    _orig_ready(self, sender, args)
    if not args.IsSuccess:
        return
    from Microsoft.Web.WebView2.Core import CoreWebView2PermissionKind, CoreWebView2PermissionState

    allowed = {CoreWebView2PermissionKind.Microphone, CoreWebView2PermissionKind.Camera}

    def on_permission(_, e):
        if e.PermissionKind in allowed and any(e.Uri.startswith(o) for o in _allowed_origins):
            e.State = CoreWebView2PermissionState.Allow

    sender.CoreWebView2.PermissionRequested += on_permission


edgechromium.EdgeChrome.on_webview_ready = _ready

__all__ = ["webview", "configure"]
