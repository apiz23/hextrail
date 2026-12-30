package dev.hextrail.mobile.widget

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import java.net.InetAddress

/**
 * Finds the Wi-Fi or Ethernet network the paired host is directly attached to.
 *
 * Widgets refresh only on that network: mobile data and VPN routes (Tailscale included)
 * never qualify, and no request leaves the phone when nothing matches. This is a data and
 * battery rule, not an identity check. The SPKI pin still authenticates the host.
 */
internal object LocalNetwork {

    @Suppress("DEPRECATION") // `allNetworks` has no synchronous replacement.
    fun findFor(context: Context, host: String): Network? {
        val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            ?: return null
        return manager.allNetworks.firstOrNull { network ->
            isLocal(manager.getNetworkCapabilities(network)) && isAttached(manager, network, host)
        }
    }

    private fun isLocal(capabilities: NetworkCapabilities?): Boolean {
        if (capabilities == null) return false
        return capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN) &&
            (
                capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ||
                    capabilities.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
                )
    }

    private fun isAttached(manager: ConnectivityManager, network: Network, host: String): Boolean {
        val links = manager.getLinkProperties(network)?.linkAddresses ?: return false
        val addresses = runCatching { network.getAllByName(host.trim('[', ']')) }.getOrNull()
            ?: return false
        return addresses.any { address ->
            links.any { link -> sameSubnet(address, link.address, link.prefixLength) }
        }
    }

    fun sameSubnet(a: InetAddress, b: InetAddress, prefixLength: Int): Boolean {
        val left = a.address
        val right = b.address
        if (left.size != right.size || prefixLength <= 0 || prefixLength > left.size * 8) return false
        for (bit in 0 until prefixLength) {
            val mask = 0x80 shr (bit % 8)
            if ((left[bit / 8].toInt() xor right[bit / 8].toInt()) and mask != 0) return false
        }
        return true
    }
}
