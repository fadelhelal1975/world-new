package com.sawacode.app;

import android.content.Context;

/** Firebase-free build (python android/build.py --nofcm): no push, the app only rings while it is open. */
public class PushService {
    static final String PREFS = "push";

    static void fetchToken(Context ctx) { }
}
