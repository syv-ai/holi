#import "HoliGitIntegrationJournal.h"
#import <sys/stat.h>
#import "HoliManagedIdentity.h"
#import <sys/file.h>
#import <fcntl.h>
#import <unistd.h>
#import <errno.h>
#import <string.h>
#import <CoreFoundation/CoreFoundation.h>
#import <CommonCrypto/CommonDigest.h>

static NSString *const HGIError = @"HoliGitIntegrationJournal";
static BOOL HGIFail(NSError **error, int code, NSString *message) {
  if (error) *error = [NSError errorWithDomain:HGIError code:code userInfo:@{NSLocalizedDescriptionKey:message}];
  return NO;
}
static BOOL HGIString(id s) { return [s isKindOfClass:NSString.class] && [s length] > 0 && [s length] <= 4096 && ![s containsString:@"\0"]; }
static BOOL HGIUUID(id s) { return HGIString(s) && [s length] == 36 && [[NSUUID alloc] initWithUUIDString:s] != nil; }
static BOOL HGIName(NSString *s) { return HGIString(s) && ![s isEqual:@"."] && ![s isEqual:@".."] && [s rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-"] invertedSet]].location == NSNotFound; }
static BOOL HGISame(struct stat a, struct stat b) { return a.st_dev == b.st_dev && a.st_ino == b.st_ino && (a.st_mode & S_IFMT) == (b.st_mode & S_IFMT); }
static int HGINoFollowPath(NSString *path) {
  if (![path isAbsolutePath]) return -1;
  int fd=open("/",O_RDONLY|O_DIRECTORY|O_CLOEXEC); if(fd<0)return -1;
  for(NSString *part in [path pathComponents]) { if([part isEqual:@"/"])continue; int next=openat(fd,part.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC); int saved=errno; close(fd); if(next<0){errno=saved;return -1;} fd=next; }
  return fd;
}
static BOOL HGIWriteAll(int fd, NSData *data) { const uint8_t *p=data.bytes; size_t n=data.length; while(n){ssize_t k=write(fd,p,n); if(k<0&&errno==EINTR)continue; if(k<=0)return NO; p+=k;n-=k;} return fsync(fd)==0; }

@interface HoliGitIntegrationJournal ()
@property(nonatomic) int directoryFD;
@property(nonatomic) int parentFD;
@property(nonatomic) int rootFD;
@property(nonatomic) int gitFD;
@property(nonatomic) int baseFD;
@property(nonatomic) struct stat rootIdentity;
@property(nonatomic) struct stat gitIdentity;
@property(nonatomic) struct stat baseIdentity;
@property(nonatomic) int leaseFD;
@property(nonatomic) struct stat directoryIdentity;
@property(nonatomic) struct stat leaseIdentity;
@property(nonatomic) NSString *transactionPath;
@property(nonatomic) NSString *uuid;
@property(nonatomic) NSDictionary *manifest;
@end
@implementation HoliGitIntegrationJournal
- (int)rootFD { return _rootFD; }
- (int)gitFD { return _gitFD; }
- (int)transactionFD { return _directoryFD; }
- (void)close { if (_leaseFD >= 0) { flock(_leaseFD, LOCK_UN); close(_leaseFD); _leaseFD=-1; } if (_directoryFD>=0) { close(_directoryFD); _directoryFD=-1; } if (_baseFD>=0) { close(_baseFD); _baseFD=-1; } if (_parentFD>=0) { close(_parentFD); _parentFD=-1; } if (_gitFD>=0) { close(_gitFD); _gitFD=-1; } if (_rootFD>=0) { close(_rootFD); _rootFD=-1; } }
- (BOOL)validateFence:(NSError **)error { return [self validateNames:error]; }
- (BOOL)validateNames:(NSError **)error {
  struct stat held, named, lease, namedLease;
  BOOL ok=_directoryFD>=0&&_parentFD>=0&&_leaseFD>=0&&_rootFD>=0&&_gitFD>=0&&_baseFD>=0&&fstat(_directoryFD,&held)==0&&fstatat(_parentFD,_transactionPath.lastPathComponent.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW)==0&&HGISame(held,named)&&HGISame(held,_directoryIdentity)&&fstat(_leaseFD,&lease)==0&&fstatat(_directoryFD,"lease",&namedLease,AT_SYMLINK_NOFOLLOW)==0&&HGISame(lease,namedLease)&&HGISame(lease,_leaseIdentity)&&S_ISREG(namedLease.st_mode)&&namedLease.st_nlink==1;
  struct stat namedRoot,namedGit,namedBase,heldRoot,heldGit,heldBase;
  NSString *root=_manifest[@"root"];
  int currentRoot=HGINoFollowPath(root),currentGit=currentRoot>=0?openat(currentRoot,".git",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC):-1,currentBase=currentGit>=0?openat(currentGit,"holi-integration",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC):-1;
  ok=ok&&currentRoot>=0&&currentGit>=0&&currentBase>=0&&fstat(_rootFD,&heldRoot)==0&&fstat(_gitFD,&heldGit)==0&&fstat(_baseFD,&heldBase)==0&&fstat(currentRoot,&namedRoot)==0&&fstat(currentGit,&namedGit)==0&&fstat(currentBase,&namedBase)==0&&HGISame(heldRoot,namedRoot)&&HGISame(heldRoot,_rootIdentity)&&HGISame(heldGit,namedGit)&&HGISame(heldGit,_gitIdentity)&&HGISame(heldBase,namedBase)&&HGISame(heldBase,_baseIdentity);
  if(currentBase>=0)close(currentBase);if(currentGit>=0)close(currentGit);if(currentRoot>=0)close(currentRoot);
  return ok?YES:HGIFail(error,EPERM,@"Journal namespace changed; evidence retained");
}
- (void)dealloc { [self close]; }
- (BOOL)loadManifest:(NSError **)error {
  int fd=openat(_directoryFD,"manifest.json",O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
  if(fd<0)return HGIFail(error,errno,@"Manifest unavailable"); struct stat a,b;
  BOOL ok=fstat(fd,&a)==0&&S_ISREG(a.st_mode)&&a.st_nlink==1&&a.st_size>=2&&a.st_size<=65536;
  NSMutableData *d=[NSMutableData data]; uint8_t buf[4096];
  while(ok){ssize_t n=read(fd,buf,sizeof(buf));if(n<0&&errno==EINTR)continue;if(n<0){ok=NO;break;}if(!n)break;if(d.length+(NSUInteger)n>65536){ok=NO;break;}[d appendBytes:buf length:n];}
  ok=ok&&fstat(fd,&b)==0&&HGISame(a,b)&&d.length==(NSUInteger)a.st_size; close(fd);
  NSDictionary *m=ok?[NSJSONSerialization JSONObjectWithData:d options:0 error:nil]:nil;
  if(![m isKindOfClass:NSDictionary.class]||![m[@"version"] isEqual:@1]||!HGIUUID(m[@"uuid"])||![m[@"uuid"] isEqual:_uuid]||!HGIString(m[@"root"])||!HGIString(m[@"remote"])||!HGIString(m[@"branch"])||!HGIString(m[@"rootDev"])||!HGIString(m[@"rootIno"])||!HGIString(m[@"gitDev"])||!HGIString(m[@"gitIno"])||!HGIUUID(m[@"nativeId"])||![m[@"artifacts"] isKindOfClass:NSArray.class]||![m[@"plan"] isKindOfClass:NSDictionary.class])return HGIFail(error,EINVAL,@"Invalid journal manifest");
  for(id record in m[@"artifacts"])if(![record isKindOfClass:NSDictionary.class]||!HGIName(record[@"name"])||![record[@"dev"] isKindOfClass:NSString.class]||![record[@"ino"] isKindOfClass:NSString.class]||![record[@"size"] isKindOfClass:NSNumber.class]||![record[@"sha256"] isKindOfClass:NSString.class])return HGIFail(error,EINVAL,@"Invalid artifact ownership");
  _manifest=m;
  NSString *root=m[@"root"], *expected=[[[root stringByAppendingPathComponent:@".git"] stringByAppendingPathComponent:@"holi-integration"] stringByAppendingPathComponent:[@"txn-" stringByAppendingString:_uuid]];
  char canonical[PATH_MAX]; if(!realpath(root.fileSystemRepresentation,canonical)||![expected isEqual:_transactionPath])return HGIFail(error,EPERM,@"Journal path is not bound to its root");
  int rfd=HGINoFollowPath(root), gfd=rfd>=0?openat(rfd,".git",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC):-1; struct stat rs,gs;
  int bfd=gfd>=0?openat(gfd,"holi-integration",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC):-1; struct stat bs;
  BOOL bound=rfd>=0&&gfd>=0&&bfd>=0&&fstat(rfd,&rs)==0&&fstat(gfd,&gs)==0&&fstat(bfd,&bs)==0&&rs.st_dev==[m[@"rootDev"] unsignedLongLongValue]&&rs.st_ino==[m[@"rootIno"] unsignedLongLongValue]&&gs.st_dev==[m[@"gitDev"] unsignedLongLongValue]&&gs.st_ino==[m[@"gitIno"] unsignedLongLongValue]&&(_baseFD<0||HGISame(bs,_baseIdentity));
  NSDictionary *identity=bound?[[HoliManagedIdentity new] readIdentityAtRoot:root error:nil]:nil; bound=bound&&[identity[@"remote"] isEqual:m[@"remote"]]&&[identity[@"branch"] isEqual:m[@"branch"]]&&[identity[@"nativeId"] isEqual:m[@"nativeId"]]; if(bfd>=0)close(bfd);if(gfd>=0)close(gfd);if(rfd>=0)close(rfd); if(!bound)return HGIFail(error,EPERM,@"Managed checkout identity changed"); return YES;
}
- (instancetype)initPath:(NSString *)path error:(NSError **)error {
  if(!HGIString(path)||![path isAbsolutePath]||![path isEqual:path.stringByStandardizingPath]){HGIFail(error,EINVAL,@"Invalid transaction path");return nil;}
  int parent=HGINoFollowPath(path.stringByDeletingLastPathComponent); int dir=HGINoFollowPath(path); if(dir<0||parent<0){if(dir>=0)close(dir);if(parent>=0)close(parent);HGIFail(error,errno,@"Cannot open transaction");return nil;}
  struct stat ds,named; if(fstat(dir,&ds)||ds.st_nlink<1||fstatat(parent,path.lastPathComponent.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW)||!HGISame(ds,named)){close(parent);close(dir);HGIFail(error,EINVAL,@"Invalid transaction directory");return nil;}
  int lease=openat(dir,"lease",O_RDWR|O_NOFOLLOW|O_CLOEXEC); struct stat ls;
  if(lease<0||fstat(lease,&ls)||!S_ISREG(ls.st_mode)||ls.st_nlink!=1||flock(lease,LOCK_EX|LOCK_NB)){if(lease>=0)close(lease);close(parent);close(dir);HGIFail(error,EBUSY,@"Journal lease unavailable");return nil;}
  self=[super init]; if(self){_directoryFD=dir;_parentFD=parent;_leaseFD=lease;_rootFD=-1;_gitFD=-1;_baseFD=-1;_directoryIdentity=ds;_leaseIdentity=ls;_transactionPath=path;_uuid=[path.lastPathComponent hasPrefix:@"txn-"]?[path.lastPathComponent substringFromIndex:4]:@""; if(![self loadManifest:error]){[self close];return nil;} _rootFD=HGINoFollowPath(_manifest[@"root"]); _gitFD=_rootFD>=0?openat(_rootFD,".git",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC):-1; _baseFD=_gitFD>=0?openat(_gitFD,"holi-integration",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC):-1; if(_rootFD<0||_gitFD<0||_baseFD<0||fstat(_rootFD,&_rootIdentity)||fstat(_gitFD,&_gitIdentity)||fstat(_baseFD,&_baseIdentity)||_rootIdentity.st_dev!=[_manifest[@"rootDev"] unsignedLongLongValue]||_rootIdentity.st_ino!=[_manifest[@"rootIno"] unsignedLongLongValue]||_gitIdentity.st_dev!=[_manifest[@"gitDev"] unsignedLongLongValue]||_gitIdentity.st_ino!=[_manifest[@"gitIno"] unsignedLongLongValue]||!HGISame(_baseIdentity,ds)){[self close];HGIFail(error,EPERM,@"Journal fence identity mismatch");return nil;}} else {close(parent);close(dir);close(lease);} return self;
}
- (instancetype)init { self=[super init]; if(self){_directoryFD=-1;_parentFD=-1;_leaseFD=-1;_rootFD=-1;_gitFD=-1;_baseFD=-1;}return self; }
- (instancetype)createAtRoot:(NSString *)root remote:(NSString *)remote branch:(NSString *)branch nativeId:(NSString *)nativeId plan:(NSData *)plan error:(NSError **)error {
  char resolved[PATH_MAX]; if(!HGIString(root)||!realpath(root.fileSystemRepresentation,resolved)||!HGIString(remote)||!HGIString(branch)|| (!HGIUUID(nativeId))||plan.length>32768){HGIFail(error,EINVAL,@"Invalid integration identity or plan");return nil;}
  NSDictionary *p=[NSJSONSerialization JSONObjectWithData:plan options:0 error:error]; if(![p isKindOfClass:NSDictionary.class]){HGIFail(error,EINVAL,@"Plan must be a JSON object");return nil;}
  NSString *r=[NSString stringWithUTF8String:resolved],*git=[r stringByAppendingPathComponent:@".git"]; struct stat rs,gs;
  int rfd=HGINoFollowPath(r),gfd=rfd>=0?openat(rfd,".git",O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC):-1; if(rfd<0||gfd<0||fstat(rfd,&rs)||fstat(gfd,&gs)||!S_ISDIR(gs.st_mode)){HGIFail(error,errno?:EINVAL,@"Invalid root or git directory");return nil;}
  NSString *base=[git stringByAppendingPathComponent:@"holi-integration"];  BOOL madeBase=mkdir(base.fileSystemRepresentation,0700)==0; if(!madeBase&&errno!=EEXIST){int saved=errno;close(rfd);close(gfd);HGIFail(error,saved,@"Cannot create journal directory");return nil;} if(madeBase&&fsync(gfd)){int saved=errno;close(rfd);close(gfd);HGIFail(error,saved,@"Cannot persist journal directory");return nil;} close(rfd); close(gfd);
  int bfd=open(base.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC); if(bfd<0){HGIFail(error,errno,@"Unsafe journal directory");return nil;}
  NSString *uuid=NSUUID.UUID.UUIDString.lowercaseString,*name=[@"txn-" stringByAppendingString:uuid],*path=[base stringByAppendingPathComponent:name];
  if(mkdirat(bfd,name.fileSystemRepresentation,0700)){close(bfd);HGIFail(error,errno,@"Cannot reserve transaction");return nil;}
  if(fsync(bfd)){close(bfd);HGIFail(error,errno,@"Cannot persist transaction reservation");return nil;} int d=openat(bfd,name.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC); if(d<0){HGIFail(error,errno,@"Cannot open transaction");return nil;}
  int l=openat(d,"lease",O_RDWR|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600); if(l<0||flock(l,LOCK_EX|LOCK_NB)){if(l>=0)close(l);close(d);HGIFail(error,errno,@"Cannot own transaction lease");return nil;}
  NSMutableDictionary *m=[@{@"version":@1,@"uuid":uuid,@"root":r,@"rootDev":[NSString stringWithFormat:@"%llu",(unsigned long long)rs.st_dev],@"rootIno":[NSString stringWithFormat:@"%llu",(unsigned long long)rs.st_ino],@"gitDev":[NSString stringWithFormat:@"%llu",(unsigned long long)gs.st_dev],@"gitIno":[NSString stringWithFormat:@"%llu",(unsigned long long)gs.st_ino],@"remote":remote,@"branch":branch,@"artifacts":@[],@"plan":p} mutableCopy]; m[@"nativeId"]=nativeId;
  NSData *bytes=[NSJSONSerialization dataWithJSONObject:m options:NSJSONWritingSortedKeys error:error]; int f=openat(d,"manifest.json",O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600); BOOL ok=f>=0&&HGIWriteAll(f,bytes); if(f>=0)close(f); ok=ok&&fsync(d)==0;
  if(ok)ok=fsync(bfd)==0; close(l);close(d);close(bfd); if(!ok){HGIFail(error,errno?:EIO,@"Cannot durably create manifest");return nil;} return [self initPath:path error:error];
}
- (instancetype)openAtPath:(NSString *)path error:(NSError **)error { return [self initPath:path error:error]; }
- (NSDictionary *)readState:(NSError **)error { return [self validateNames:error]&&[self loadManifest:error]?_manifest:nil; }
- (BOOL)publish:(NSDictionary *)manifest error:(NSError **)error {
  if(![self validateNames:error]||![self loadManifest:error])return NO;
  NSData *bytes=[NSJSONSerialization dataWithJSONObject:manifest options:NSJSONWritingSortedKeys error:error];
  if(!bytes||bytes.length>65536)return HGIFail(error,EFBIG,@"Journal state exceeds bound");
  NSString *tmp=[@".journal-" stringByAppendingString:NSUUID.UUID.UUIDString.lowercaseString];
  int fd=openat(_directoryFD,tmp.fileSystemRepresentation,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600);
  if(fd<0)return HGIFail(error,errno,@"Cannot reserve journal publication");
  BOOL ok=HGIWriteAll(fd,bytes); int saved=errno; if(close(fd)&&ok){ok=NO;saved=errno;}
  if(ok)ok=renameat(_directoryFD,tmp.fileSystemRepresentation,_directoryFD,"manifest.json")==0;
  if(ok)ok=fsync(_directoryFD)==0; if(!ok)return HGIFail(error,saved?:errno?:EIO,@"Journal publication failed; evidence retained");
  _manifest=manifest; return YES;
}
- (BOOL)replaceState:(NSDictionary *)state error:(NSError **)error {
  if(![state isKindOfClass:NSDictionary.class]||![state[@"uuid"] isEqual:_uuid]||![state[@"version"] isEqual:@1]||![state[@"root"] isEqual:_manifest[@"root"]]||![state[@"rootDev"] isEqual:_manifest[@"rootDev"]]||![state[@"rootIno"] isEqual:_manifest[@"rootIno"]]||![state[@"nativeId"] isEqual:_manifest[@"nativeId"]]||![state[@"gitDev"] isEqual:_manifest[@"gitDev"]]||![state[@"gitIno"] isEqual:_manifest[@"gitIno"]]||![state[@"remote"] isEqual:_manifest[@"remote"]]||![state[@"branch"] isEqual:_manifest[@"branch"]]||![state[@"artifacts"] isEqual:_manifest[@"artifacts"]]||![state[@"plan"] isEqual:_manifest[@"plan"]])return HGIFail(error,EINVAL,@"State ownership mismatch");
  return [self publish:state error:error];
}
- (BOOL)replaceProgress:(NSDictionary *)progress error:(NSError **)error {
  if (![progress isKindOfClass:NSDictionary.class]) return HGIFail(error,EINVAL,@"Progress must be a dictionary");
  NSMutableDictionary *state=[_manifest mutableCopy]; state[@"progress"]=[progress copy];
  return [self replaceState:state error:error];
}
- (BOOL)writeArtifact:(NSData *)data named:(NSString *)name error:(NSError **)error {
  if(![self validateNames:error]||![self loadManifest:error])return NO;
  if(!HGIName(name)||[name isEqual:@"manifest.json"]||[name isEqual:@"lease"]||[[_manifest[@"artifacts"] valueForKey:@"name"] containsObject:name]||data.length>16*1024*1024)return HGIFail(error,EINVAL,@"Invalid artifact");
  int f=openat(_directoryFD,name.fileSystemRepresentation,O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW|O_CLOEXEC,0600); if(f<0)return HGIFail(error,errno,@"Artifact already exists or is unsafe");
  struct stat created; BOOL ok=fstat(f,&created)==0&&S_ISREG(created.st_mode)&&created.st_nlink==1&&HGIWriteAll(f,data); int saved=errno; if(close(f)&&ok){ok=NO;saved=errno;}
  if(!ok)return HGIFail(error,saved?:EIO,@"Artifact durability failed; evidence retained");
  unsigned char digest[CC_SHA256_DIGEST_LENGTH]; CC_SHA256(data.bytes,(CC_LONG)data.length,digest); NSMutableString *hex=[NSMutableString string]; for(NSUInteger i=0;i<sizeof(digest);i++) [hex appendFormat:@"%02x",digest[i]]; NSMutableDictionary *m=[_manifest mutableCopy]; m[@"artifacts"]=[_manifest[@"artifacts"] arrayByAddingObject:@{@"name":name,@"dev":[NSString stringWithFormat:@"%llu",(unsigned long long)created.st_dev],@"ino":[NSString stringWithFormat:@"%llu",(unsigned long long)created.st_ino],@"size":@(data.length),@"sha256":hex}]; return [self publish:m error:error];
}
- (BOOL)cleanupRecordedArtifacts:(NSError **)error {
  if(![self validateFence:error]||![self loadManifest:error])return NO;
  if (!_manifest[@"cleanupIntent"]) { NSMutableDictionary *intent=[_manifest mutableCopy]; intent[@"cleanupIntent"]=@YES; if(![self publish:intent error:error])return NO; }
  while ([(NSArray *)_manifest[@"artifacts"] count]) {
    NSDictionary *record=_manifest[@"artifacts"][0]; NSString *name=record[@"name"];
    if (![self validateFence:error]) return NO;
    struct stat st;
    if (fstatat(_directoryFD,name.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW)==0) {
      NSData *bytes=[self readArtifactNamed:name error:error];
      if (!bytes || ![self validateFence:error] || fstatat(_directoryFD,name.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW) || !S_ISREG(st.st_mode) || st.st_nlink!=1 || st.st_dev!=[record[@"dev"] unsignedLongLongValue] || st.st_ino!=[record[@"ino"] unsignedLongLongValue] || st.st_size!=[record[@"size"] unsignedLongLongValue]) return HGIFail(error,EPERM,@"Recorded artifact changed; evidence retained");
      if (unlinkat(_directoryFD,name.fileSystemRepresentation,0)) return HGIFail(error,errno,@"Artifact cleanup incomplete");
      if (fsync(_directoryFD)) return HGIFail(error,errno,@"Artifact cleanup not durable");
    } else if (errno!=ENOENT) return HGIFail(error,errno,@"Cannot inspect artifact cleanup");
    NSMutableDictionary *m=[_manifest mutableCopy]; NSMutableArray *remaining=[m[@"artifacts"] mutableCopy]; [remaining removeObjectAtIndex:0]; m[@"artifacts"]=remaining;
    if (![self publish:m error:error]) return NO;
  }
  NSMutableDictionary *done=[_manifest mutableCopy]; [done removeObjectForKey:@"cleanupIntent"]; return [self publish:done error:error];
}
- (NSData *)readArtifactNamed:(NSString *)name error:(NSError **)error {
  if(![self validateNames:error]||![self loadManifest:error])return nil;
  NSDictionary *record=nil; for(NSDictionary *candidate in _manifest[@"artifacts"]) if([candidate[@"name"] isEqual:name]) { record=candidate; break; }
  if(!record||!HGIName(name)) { HGIFail(error,ENOENT,@"Artifact is not recorded"); return nil; }
  int fd=openat(_directoryFD,name.fileSystemRepresentation,O_RDONLY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK); struct stat before,after;
  if(fd<0||fstat(fd,&before)||!S_ISREG(before.st_mode)||before.st_nlink!=1||before.st_dev!=[record[@"dev"] unsignedLongLongValue]||before.st_ino!=[record[@"ino"] unsignedLongLongValue]||before.st_size!=[record[@"size"] unsignedLongLongValue]) { if(fd>=0)close(fd); HGIFail(error,EPERM,@"Artifact ownership changed"); return nil; }
  NSMutableData *data=[NSMutableData dataWithCapacity:(NSUInteger)before.st_size]; uint8_t buf[4096]; ssize_t n; while((n=read(fd,buf,sizeof(buf)))>0)[data appendBytes:buf length:(NSUInteger)n]; BOOL ok=n==0&&fstat(fd,&after)==0&&HGISame(before,after)&&after.st_size==before.st_size; close(fd);
  unsigned char digest[CC_SHA256_DIGEST_LENGTH]; CC_SHA256(data.bytes,(CC_LONG)data.length,digest); NSMutableString *hex=[NSMutableString string]; for(NSUInteger i=0;i<sizeof(digest);i++)[hex appendFormat:@"%02x",digest[i]];
  if(!ok||![hex isEqual:record[@"sha256"]]) { HGIFail(error,EPERM,@"Artifact content changed"); return nil; } return data;
}
- (BOOL)finalizeCompleted:(NSError **)error {
  if(![self validateNames:error]) return NO;
  // Persist the completion marker before reclaiming anything. A relaunch can
  // recognize this state and continue cleanup if power is lost below.
  NSMutableDictionary *completed = [_manifest mutableCopy];
  completed[@"finalized"] = @YES;
  if (![self publish:completed error:error]) return NO;
  return [self cleanupRecordedArtifacts:error];
}
@end
