#include <errno.h>
#include <stddef.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/uio.h>
#include <unistd.h>

static dev_t protectedDevice;
static ino_t protectedInode;
static size_t protectedReads;

void holiObserveReads(dev_t device, ino_t inode) {
  protectedDevice = device;
  protectedInode = inode;
  protectedReads = 0;
}
size_t holiObservedReads(void) { return protectedReads; }
static void observeRead(int fd) {
  int saved = errno;
  struct stat st;
  if (protectedInode && !fstat(fd, &st) && st.st_dev == protectedDevice && st.st_ino == protectedInode) protectedReads++;
  errno = saved;
}
static ssize_t observedRead(int fd, void *bytes, size_t count) {
  observeRead(fd);
  return read(fd,bytes,count);
}
static ssize_t observedPread(int fd, void *bytes, size_t count, off_t offset) {
  observeRead(fd);
  return pread(fd,bytes,count,offset);
}
static ssize_t observedReadv(int fd, const struct iovec *vectors, int count) {
  observeRead(fd);
  return readv(fd,vectors,count);
}
static ssize_t observedPreadv(int fd, const struct iovec *vectors, int count, off_t offset) {
  observeRead(fd);
  return preadv(fd,vectors,count,offset);
}
static void *observedMmap(void *address, size_t length, int protection, int flags, int fd, off_t offset) {
  if (protection & (PROT_READ | PROT_EXEC)) observeRead(fd);
  return mmap(address,length,protection,flags,fd,offset);
}
extern ssize_t systemReadNoCancel(int, void *, size_t) __asm("_read$NOCANCEL");
extern ssize_t systemPreadNoCancel(int, void *, size_t, off_t) __asm("_pread$NOCANCEL");
static ssize_t observedReadNoCancel(int fd, void *bytes, size_t count) {
  observeRead(fd);
  return systemReadNoCancel(fd,bytes,count);
}
static ssize_t observedPreadNoCancel(int fd, void *bytes, size_t count, off_t offset) {
  observeRead(fd);
  return systemPreadNoCancel(fd,bytes,count,offset);
}
__attribute__((used,section("__DATA,__interpose"))) static const struct { const void *replacement; const void *original; } readObservers[] = {
  {(const void *)observedRead,(const void *)read},
  {(const void *)observedPread,(const void *)pread},
  {(const void *)observedReadv,(const void *)readv},
  {(const void *)observedPreadv,(const void *)preadv},
  {(const void *)observedMmap,(const void *)mmap},
  {(const void *)observedReadNoCancel,(const void *)systemReadNoCancel},
  {(const void *)observedPreadNoCancel,(const void *)systemPreadNoCancel}
};
