package com.danielodea.livepad.net

import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build

/**
 * Android 17 (API 37) lets an app reach other devices on the Wi-Fi only with this permission. Without it every
 * connection to the computer fails as if the computer were not there, so it is asked for before the first one.
 */
object LocalNetwork {
    const val PERMISSION = "android.permission.ACCESS_LOCAL_NETWORK"
    private const val FIRST_SDK = 37

    fun mustAsk(sdk: Int, granted: Boolean): Boolean = sdk >= FIRST_SDK && !granted

    fun mustAsk(context: Context): Boolean =
        mustAsk(Build.VERSION.SDK_INT, context.checkSelfPermission(PERMISSION) == PackageManager.PERMISSION_GRANTED)

    /** False = this phone has no Wi-Fi (or cable) at all: the reason to give once a computer did not answer. */
    @Suppress("DEPRECATION") // the list of networks: the default one is mobile data when the Wi-Fi has no internet
    fun onWifi(context: Context): Boolean {
        val cm = context.getSystemService(ConnectivityManager::class.java) ?: return true
        return cm.allNetworks.any { n ->
            val c = cm.getNetworkCapabilities(n)
            c != null && (c.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || c.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))
        }
    }
}
