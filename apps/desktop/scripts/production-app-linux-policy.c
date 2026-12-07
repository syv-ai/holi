#define _GNU_SOURCE
#include <errno.h>
#include <linux/capability.h>
#if defined(__has_include)
#if __has_include(<linux/landlock.h>)
#include <linux/landlock.h>
#else
#define LANDLOCK_CREATE_RULESET_VERSION (1U << 0)
#define LANDLOCK_RULE_NET_PORT 2
#endif
#else
#include <linux/landlock.h>
#endif
#include <net/if.h>
#include <ifaddrs.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <unistd.h>
#include <fcntl.h>

#ifndef LANDLOCK_ACCESS_NET_BIND_TCP
#define LANDLOCK_ACCESS_NET_BIND_TCP (1ULL << 0)
#define LANDLOCK_ACCESS_NET_CONNECT_TCP (1ULL << 1)
#endif
#ifndef LANDLOCK_RULE_NET_PORT
#define LANDLOCK_RULE_NET_PORT 2
#endif
struct holi_ruleset_attr { uint64_t handled_access_fs; uint64_t handled_access_net; };
struct holi_net_port_attr { uint64_t allowed_access; uint64_t port; };
#ifndef SYS_landlock_create_ruleset
#define SYS_landlock_create_ruleset 444
#define SYS_landlock_add_rule 445
#define SYS_landlock_restrict_self 446
#endif

static int fail(const char *message) {
  fprintf(stderr, "production-app-linux-policy: %s: %s\n", message, strerror(errno));
  return 1;
}

static int ports_valid(const char *text) {
  if (!text[0] || text[0] == ',' || text[strlen(text) - 1] == ',' || strstr(text, ",,")) return 0;
  for (const char *p = text; *p; p++) if ((*p < '0' || *p > '9') && *p != ',') return 0;
  char *copy = strdup(text);
  if (!copy) return 0;
  unsigned char seen[65536] = {0};
  char *save = NULL;
  for (char *part = strtok_r(copy, ",", &save); part; part = strtok_r(NULL, ",", &save)) {
    char *end = NULL;
    errno = 0;
    long value = strtol(part, &end, 10);
    if (errno || end == part || *end || value < 1 || value > 65535 || seen[value]) { free(copy); return 0; }
    seen[value] = 1;
  }
  int valid = copy[0] != '\0';
  free(copy);
  return valid;
}

static int loopback_only(void) {
  struct ifaddrs *list = NULL;
  if (getifaddrs(&list) < 0) return 0;
  int ok = 1;
  for (struct ifaddrs *p = list; p; p = p->ifa_next) {
    if (!p->ifa_name) { ok = 0; break; }
    if (strcmp(p->ifa_name, "lo") != 0) { ok = 0; break; }
  }
  freeifaddrs(list);
  if (!ok) return 0;
  FILE *f = fopen("/proc/net/route", "r");
  if (!f) return 0;
  char line[512];
  if (!fgets(line, sizeof line, f)) { fclose(f); return 0; }
  while (fgets(line, sizeof line, f)) {
    char iface[IFNAMSIZ]; unsigned long dest, gateway, flags;
    if (sscanf(line, "%15s %lx %lx %lx", iface, &dest, &gateway, &flags) != 4 || strcmp(iface, "lo")) { fclose(f); return 0; }
  }
  fclose(f);
  f = fopen("/proc/net/ipv6_route", "r");
  if (!f) return 0;
  while (fgets(line, sizeof line, f)) {
    char destination[33], source[33], next[33], iface[IFNAMSIZ]; unsigned plen, splen, metric, refcnt, use, flags;
    if (sscanf(line, "%32s %x %32s %x %32s %x %x %x %x %15s", destination, &plen, source, &splen, next, &metric, &refcnt, &use, &flags, iface) != 10 || strcmp(iface, "lo")) { fclose(f); return 0; }
    if (plen > 128) { fclose(f); return 0; }
  }
  fclose(f);
  return 1;
}

int main(int argc, char **argv) {
  if (argc < 3 || !ports_valid(argv[1])) { fprintf(stderr, "usage: policy-executable comma-separated-allowed-TCP-ports command args...\n"); return 2; }
  if (geteuid() == 0) { fprintf(stderr, "production-app-linux-policy: refusing root\n"); return 1; }
  if (!loopback_only()) { fprintf(stderr, "production-app-linux-policy: network is not loopback-only\n"); return 1; }
  long abi = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  if (abi < 4) { fprintf(stderr, "production-app-linux-policy: Landlock ABI 4 required\n"); return 1; }
  struct holi_ruleset_attr ruleset = { .handled_access_net = LANDLOCK_ACCESS_NET_BIND_TCP | LANDLOCK_ACCESS_NET_CONNECT_TCP };
  int fd = syscall(SYS_landlock_create_ruleset, &ruleset, sizeof ruleset, 0);
  if (fd < 0) return fail("cannot create Landlock ruleset");
  char *copy = strdup(argv[1]), *save = NULL;
  if (!copy) { close(fd); return fail("cannot allocate port rules"); }
  for (char *part = strtok_r(copy, ",", &save); part; part = strtok_r(NULL, ",", &save)) {
    struct holi_net_port_attr rule = { .allowed_access = ruleset.handled_access_net, .port = strtoul(part, NULL, 10) };
    if (syscall(SYS_landlock_add_rule, fd, LANDLOCK_RULE_NET_PORT, &rule, 0) < 0) { free(copy); close(fd); return fail("cannot add Landlock port rule"); }
  }
  free(copy);
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0) { close(fd); return fail("cannot set no_new_privs"); }
  if (syscall(SYS_landlock_restrict_self, fd, 0) < 0) { close(fd); return fail("cannot enforce Landlock ruleset"); }
  close(fd);
  for (int cap = 0; cap <= CAP_LAST_CAP; cap++) {
    if (prctl(PR_CAPBSET_DROP, cap, 0, 0, 0) < 0 && errno != EINVAL) return fail("cannot drop capability bounding set");
  }
  if (prctl(PR_CAP_AMBIENT, PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0) < 0 && errno != EINVAL) return fail("cannot clear ambient capabilities");
  struct __user_cap_header_struct header = { .version = _LINUX_CAPABILITY_VERSION_3, .pid = 0 };
  struct __user_cap_data_struct caps[2] = {{0}};
  if (syscall(SYS_capset, &header, caps) < 0) return fail("cannot drop capabilities");
  execv(argv[2], &argv[2]);
  return fail("cannot execute command");
}
