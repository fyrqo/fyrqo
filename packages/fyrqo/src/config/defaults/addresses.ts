/**
 * What `fetchPublic` refuses to connect to (RFC 0045 §9), on both servers. Imported directly
 * (`#config/defaults-addresses`), not re-exported.
 *
 * The ranges are all those of IANA's IPv4 and IPv6 Special-Purpose Address Registries (RFC 6890, RFC 8190), also the few
 * that are reachable everywhere: none of them is where a page or an API is. Multicast has registries of its own. Of
 * IPv6, only 2000::/3 is given out as global unicast (RFC 4291), so the rest is refused whole. One address is in no
 * registry: that of a cloud's own services.
 */
export const NOT_PUBLIC = [
  '0.0.0.0/8', // this network: RFC 791, RFC 1122
  '10.0.0.0/8', // private: RFC 1918
  '100.64.0.0/10', // shared by the customers of a provider: RFC 6598
  '127.0.0.0/8', // loopback: RFC 1122
  '168.63.129.16/32', // the services of Azure for its own machines, which nobody else reaches
  '169.254.0.0/16', // link-local, where clouds have their metadata: RFC 3927
  '172.16.0.0/12', // private: RFC 1918
  '192.0.0.0/24', // protocol assignments: RFC 6890 (in it RFC 7335, 7600, 7723, 8155, 7050 and 8880)
  '192.0.2.0/24', // documentation: RFC 5737
  '192.31.196.0/24', // AS112: RFC 7535
  '192.52.193.0/24', // AMT: RFC 7450
  '192.88.99.0/24', // 6to4 relays, given up: RFC 7526
  '192.168.0.0/16', // private: RFC 1918
  '192.175.48.0/24', // AS112: RFC 7534
  '198.18.0.0/15', // benchmarks: RFC 2544
  '198.51.100.0/24', // documentation: RFC 5737
  '203.0.113.0/24', // documentation: RFC 5737
  '224.0.0.0/4', // multicast: RFC 5771
  '240.0.0.0/4', // reserved: RFC 1112, and broadcast: RFC 919, RFC 8190
  // Below 2000::/3: :: and ::1 (RFC 4291), ::ffff:0:0/96 and ::/96 with an IPv4 address in them (RFC 4291), 64:ff9b::/96
  // (`NAT64_PREFIX` below), 64:ff9b:1::/48 (RFC 8215), 100::/64 (RFC 6666) and 100:0:0:1::/64 (RFC 9780).
  '::/3',
  '2001::/23', // protocol assignments: RFC 2928 (in it Teredo, RFC 4380, and RFC 5180, 7343, 7450, 7535, 9374)
  '2001:db8::/32', // documentation: RFC 3849
  '2002::/16', // 6to4, with an IPv4 address in it: RFC 3056
  '2620:4f:8000::/48', // AS112: RFC 7534
  '3fff::/20', // documentation: RFC 9637
  // Above 2000::/3: 5f00::/16 (RFC 9602), fc00::/7 private (RFC 4193), fe80::/10 link-local and ff00::/8 multicast
  // (RFC 4291), and what is not given out.
  '4000::/2',
  '8000::/1',
]

/**
 * Where a network without IPv4 has the rest of the internet: the last 32 bits are an IPv4 address (RFC 6052), and that
 * one is checked. The resolver of such a network gives these addresses for every name without an IPv6 address.
 */
export const NAT64_PREFIX = '64:ff9b::/96'
