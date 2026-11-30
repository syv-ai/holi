#import "HoliGitIntegrationFiles.h"
#import <git2.h>
#import <sys/stat.h>
#import <fcntl.h>
#import <unistd.h>
#import <dirent.h>
#import <errno.h>
#import <string.h>
#import <stdio.h>

static BOOL HGIFail(NSError **error, int code, NSString *message) {
  if (error) *error = [NSError errorWithDomain:@"HoliGitIntegrationFiles" code:code userInfo:@{NSLocalizedDescriptionKey:message}];
  errno = code; return NO;
}
static BOOL HGIName(id value) {
  if (![value isKindOfClass:NSString.class] || ![value length] || [value isEqual:@"."] || [value isEqual:@".."] || [value containsString:@"/"]) return NO;
  const char *bytes = [value UTF8String]; return bytes && strlen(bytes) == [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
}
static BOOL HGIPath(id value) {
  if (![value isKindOfClass:NSString.class] || ![value length] || [value lengthOfBytesUsingEncoding:NSUTF8StringEncoding] >= PATH_MAX) return NO;
  for (NSString *part in [value componentsSeparatedByString:@"/"]) if (!HGIName(part)) return NO; return YES;
}
static BOOL HGIIdentityEqual(struct stat a, struct stat b) { return a.st_dev == b.st_dev && a.st_ino == b.st_ino && (a.st_mode & S_IFMT) == (b.st_mode & S_IFMT); }
static NSDictionary *HGIIdentity(struct stat st) { return @{ @"dev":@((unsigned long long)st.st_dev), @"ino":@((unsigned long long)st.st_ino), @"type":@((unsigned long long)(st.st_mode & S_IFMT)) }; }
static BOOL HGIIdentityMatches(struct stat st, NSDictionary *identity) { return [identity isKindOfClass:NSDictionary.class] && st.st_dev == [identity[@"dev"] unsignedLongLongValue] && st.st_ino == [identity[@"ino"] unsignedLongLongValue] && (st.st_mode & S_IFMT) == [identity[@"type"] unsignedLongLongValue]; }
static id HGIFileState(int directory, NSString *name, struct stat *identity, NSError **error) {
  struct stat named, opened, final;
  if (fstatat(directory,name.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW)) { if(errno==ENOENT)return NSNull.null; HGIFail(error,errno,@"Cannot inspect publication entry");return nil; }
  if (!S_ISREG(named.st_mode)||named.st_nlink!=1) { HGIFail(error,EINVAL,@"Publication entry is not a single-link regular file");return nil; }
  int fd=openat(directory,name.fileSystemRepresentation,O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_CLOEXEC);
  if(fd<0||fstat(fd,&opened)||!HGIIdentityEqual(named,opened)){if(fd>=0)close(fd);HGIFail(error,EPERM,@"Publication entry changed while opening");return nil;}
  git_oid oid;
  NSMutableData *data=[NSMutableData data]; unsigned char buffer[65536]; BOOL ok=YES;
  while(ok){ssize_t n=read(fd,buffer,sizeof(buffer));if(n<0&&errno==EINTR)continue;if(n<0){ok=NO;break;}if(!n)break;if(data.length+(NSUInteger)n>64*1024*1024){ok=NO;break;}[data appendBytes:buffer length:(NSUInteger)n];}
  ok=ok&&fstat(fd,&final)==0&&HGIIdentityEqual(opened,final)&&final.st_nlink==1&&fstatat(directory,name.fileSystemRepresentation,&named,AT_SYMLINK_NOFOLLOW)==0&&HGIIdentityEqual(final,named);close(fd);
  if(!ok){HGIFail(error,EAGAIN,@"Publication entry changed while reading");return nil;}
  if(git_odb_hash(&oid,data.bytes,data.length,GIT_OBJECT_BLOB)){HGIFail(error,EIO,@"Cannot hash publication entry");return nil;}
  if(identity)*identity=final;
  return @{ @"oid":[NSString stringWithUTF8String:git_oid_tostr_s(&oid)], @"mode":@((final.st_mode&S_IXUSR)?33261:33188) };
}
static BOOL HGIValidState(id state) {
  if(state==NSNull.null)return YES;
  if(![state isKindOfClass:NSDictionary.class]||![state[@"oid"] isKindOfClass:NSString.class]||[state[@"oid"] length]!=40||![state[@"mode"] isKindOfClass:NSNumber.class])return NO;
  int mode=[state[@"mode"] intValue];if(mode!=33188&&mode!=33261)return NO;git_oid oid;return git_oid_fromstr(&oid,[state[@"oid"] UTF8String])==0;
}
static int HGIParent(int root, NSString *path, BOOL create, NSString **leaf, NSError **error) {
  if(!HGIPath(path)){HGIFail(error,EINVAL,@"Invalid integration path");return -1;}
  NSArray *parts=[path componentsSeparatedByString:@"/"];int fd=dup(root);if(fd<0){HGIFail(error,errno,@"Cannot retain integration root");return -1;}
  for(NSUInteger i=0;i+1<parts.count;i++){
    NSString *part=parts[i];int child=openat(fd,part.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);
    if(child<0&&create&&errno==ENOENT){if(mkdirat(fd,part.fileSystemRepresentation,0755)||fsync(fd)){int e=errno;close(fd);HGIFail(error,e,@"Cannot create publication directory");return -1;}child=openat(fd,part.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC);if(child>=0&&fsync(child)){int e=errno;close(child);close(fd);HGIFail(error,e,@"Cannot sync publication directory");return -1;}}
    if(child<0){int e=errno;close(fd);HGIFail(error,e,@"Cannot traverse publication path");return -1;}close(fd);fd=child;
  }
  *leaf=parts.lastObject;return fd;
}
static BOOL HGIFence(HoliGitIntegrationJournal *journal,NSError **error){return [journal validateFence:error];}
static NSDictionary *HGIProgress(HoliGitIntegrationJournal *journal,NSError **error){NSDictionary *state=[journal readState:error];if(!state)return nil;id p=state[@"progress"];return [p isKindOfClass:NSDictionary.class]?p:@{};}
static BOOL HGIStore(HoliGitIntegrationJournal *journal,NSDictionary *progress,NSDictionary *files,NSError **error){NSMutableDictionary *p=[progress mutableCopy];p[@"files"]=[files copy];return [journal replaceProgress:p error:error];}
static BOOL HGIInspect(HoliGitIntegrationJournal *journal,NSDictionary *change,NSDictionary *witness,NSString **leafOut,int *parentOut,id *stateOut,struct stat *identityOut,NSError **error){
  if(!HGIFence(journal,error))return NO;NSString *leaf=nil;int parent=HGIParent(journal.rootFD,change[@"path"],NO,&leaf,error);
  if(parent<0){if(errno==ENOENT||errno==ENOTDIR){*stateOut=NSNull.null;*parentOut=-1;*leafOut=leaf;return YES;}return NO;}
  struct stat st;id current=HGIFileState(parent,leaf,&st,error);
  if(!current){
    if(error&&*error&&(*error).code==EISDIR){
      // Directory-to-file transitions are authorized only when this exact
      // directory was witnessed during preflight. It is removed later with
      // rmdir (never recursively), after tracked descendants have gone.
      if(!witness||!HGIIdentityMatches(st,witness[@"oldDirectoryIdentity"])){
        if(fstatat(parent,leaf.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW)||!S_ISDIR(st.st_mode)||!witness[@"oldDirectoryIdentity"]){close(parent);return HGIFail(error,EBUSY,@"Unwitnessed directory blocks publication");}
        NSMutableDictionary *updated=[witness mutableCopy];updated[@"oldDirectoryIdentity"]=HGIIdentity(st);
        NSDictionary *progress=HGIProgress(journal,error);NSMutableDictionary *files=[progress[@"files"] mutableCopy]?:[NSMutableDictionary dictionary];files[change[@"path"]]=updated;
        if(!progress||!HGIStore(journal,progress,files,error)){close(parent);return NO;}
      }
      *leafOut=leaf;*parentOut=parent;*stateOut=NSNull.null;if(identityOut)*identityOut=st;return YES;
    }
    close(parent);return NO;
  }
  *leafOut=leaf;*parentOut=parent;*stateOut=current;if(current!=NSNull.null&&identityOut)*identityOut=st;return YES;
}
BOOL HGIPreflightIntegrationFiles(HoliGitIntegrationJournal *journal,NSArray<NSDictionary *> *changes,NSError **error){
  if(!journal||![changes isKindOfClass:NSArray.class]||changes.count>100000||!HGIFence(journal,error))return HGIFail(error,EINVAL,@"Invalid integration journal or changes");
  NSDictionary *progress=HGIProgress(journal,error);if(!progress)return NO;NSMutableDictionary *files=[(progress[@"files"] isKindOfClass:NSDictionary.class]?progress[@"files"]:@{}) mutableCopy];NSMutableSet *paths=[NSMutableSet set],*artifacts=[NSMutableSet set];
  for(NSDictionary *c in changes){
    NSString *path=c[@"path"];if(![c isKindOfClass:NSDictionary.class]||!HGIPath(path)||!HGIValidState(c[@"old"])||!HGIValidState(c[@"new"])||!HGIName(c[@"newArtifact"])||!HGIName(c[@"oldSlot"])||[paths containsObject:path])return HGIFail(error,EINVAL,@"Invalid or duplicate integration change");[paths addObject:path];
    for(NSString *n in @[c[@"newArtifact"],c[@"oldSlot"],[c[@"newArtifact"] stringByAppendingString:@".publish"]]){if([artifacts containsObject:n])return HGIFail(error,EINVAL,@"Aliased transaction artifact");[artifacts addObject:n];}
    NSDictionary *w=files[path];NSString *leaf=nil;int parent=-1;id current=nil;struct stat st;
    if(!HGIInspect(journal,c,w,&leaf,&parent,&current,&st,error))return NO;
    if([c[@"old"] isEqual:c[@"new"]]){if(parent>=0)close(parent);if(![current isEqual:c[@"old"]])return HGIFail(error,EBUSY,@"Tracked working content changed");continue;}
    if(!w){NSMutableDictionary *newW=[NSMutableDictionary dictionary];if(parent>=0&&current!=NSNull.null){if(![current isEqual:c[@"old"]]){close(parent);return HGIFail(error,EBUSY,@"Working content differs from authorized old image");}newW[@"oldIdentity"]=HGIIdentity(st);}else if(c[@"old"]!=NSNull.null){if(parent>=0)close(parent);return HGIFail(error,EBUSY,@"Old working image is absent without a publication witness");}files[path]=newW;w=newW;}
    if(parent>=0)close(parent);
    if(c[@"new"]!=NSNull.null){NSError *artifactError=nil;NSData *bytes=[journal readArtifactNamed:c[@"newArtifact"] error:&artifactError];if(!bytes)return HGIFail(error,artifactError.code?:EPERM,@"Immutable publication source is unavailable or changed");git_oid oid;if(git_odb_hash(&oid,bytes.bytes,bytes.length,GIT_OBJECT_BLOB)||![c[@"new"][@"oid"] isEqual:[NSString stringWithUTF8String:git_oid_tostr_s(&oid)]])return HGIFail(error,EPERM,@"Immutable publication source does not match the plan");}
    if(![current isEqual:c[@"old"]]&&![current isEqual:c[@"new"]]&&current!=NSNull.null)return HGIFail(error,EBUSY,@"Newer working content prevents recovery");
    if(w[@"displaced"]){struct stat slot; if(!w[@"oldIdentity"]||fstatat(journal.transactionFD,[c[@"oldSlot"] fileSystemRepresentation],&slot,AT_SYMLINK_NOFOLLOW)||!HGIIdentityMatches(slot,w[@"oldIdentity"]))return HGIFail(error,EBUSY,@"Displacement witness is missing or changed");}
    if([current isEqual:c[@"new"]]&&c[@"new"]!=NSNull.null){NSDictionary *expectedIdentity=w[@"publishedIdentity"]?:w[@"scratchIdentity"];if(!expectedIdentity||parent<0||!HGIIdentityMatches(st,expectedIdentity))return HGIFail(error,EBUSY,@"Matching bytes do not prove publication ownership");}
  }
  return HGIStore(journal,progress,files,error);
}
static BOOL HGIWriteScratch(HoliGitIntegrationJournal *journal,NSDictionary *change,NSDictionary *progress,NSMutableDictionary *files,NSError **error){
  NSString *path=change[@"path"],*scratch=[change[@"newArtifact"] stringByAppendingString:@".publish"];NSMutableDictionary *w=[files[path] mutableCopy]?:[NSMutableDictionary dictionary];
  struct stat existing;BOOL rebuilding=NO;int fd=-1;
  if(fstatat(journal.transactionFD,scratch.fileSystemRepresentation,&existing,AT_SYMLINK_NOFOLLOW)==0){
    if(!w[@"scratchIdentity"]||!HGIIdentityMatches(existing,w[@"scratchIdentity"])||!S_ISREG(existing.st_mode)||existing.st_nlink!=1)return HGIFail(error,EPERM,@"Unknown publication scratch retained");
    NSError *scratchError=nil;id state=HGIFileState(journal.transactionFD,scratch,NULL,&scratchError);
    if(state&&[state isEqual:change[@"new"]])return YES;
    // A recorded scratch inode is ours even when its write was interrupted.
    // Rebuild only that inode from the still-verified immutable source.
    rebuilding=YES;
  }else if(errno!=ENOENT)return HGIFail(error,errno,@"Cannot inspect publication scratch");
  NSData *source=[journal readArtifactNamed:change[@"newArtifact"] error:error];if(!source)return NO;
  if(!HGIFence(journal,error))return NO;
  fd=openat(journal.transactionFD,scratch.fileSystemRepresentation,O_WRONLY|O_NOFOLLOW|O_CLOEXEC|(rebuilding?0:(O_CREAT|O_EXCL)),0600);
  if(fd<0)return HGIFail(error,errno,@"Cannot reserve publication scratch");struct stat created;if(fstat(fd,&created)||!S_ISREG(created.st_mode)||created.st_nlink!=1||(rebuilding&&!HGIIdentityMatches(created,w[@"scratchIdentity"]))){int e=errno?:EPERM;close(fd);return HGIFail(error,e,@"Unsafe publication scratch");}
  if(rebuilding&&ftruncate(fd,0)){int e=errno;close(fd);return HGIFail(error,e,@"Cannot reconstruct owned publication scratch");}
  if(!rebuilding){
    // Claim the newly created inode durably before writing one source byte.
    w[@"scratchIdentity"]=HGIIdentity(created);files[path]=w;if(!HGIStore(journal,progress,files,error)){close(fd);return NO;}
  }
  const uint8_t *p=source.bytes;NSUInteger left=source.length;BOOL ok=YES;while(left){ssize_t n=write(fd,p,left);if(n<0&&errno==EINTR)continue;if(n<=0){ok=NO;break;}p+=n;left-=(NSUInteger)n;}
  ok=ok&&fchmod(fd,[change[@"new"][@"mode"] intValue]==33261?0755:0644)==0&&fsync(fd)==0;int saved=errno;if(close(fd)&&ok){ok=NO;saved=errno;}if(!ok||fsync(journal.transactionFD))return HGIFail(error,saved?:EIO,@"Publication scratch is not durable");
  NSError *stateError=nil;int verify=openat(journal.transactionFD,scratch.fileSystemRepresentation,O_RDONLY|O_NOFOLLOW|O_CLOEXEC);struct stat after;BOOL valid=verify>=0&&fstat(verify,&after)==0&&HGIIdentityMatches(after,w[@"scratchIdentity"])&&after.st_nlink==1;close(verify);if(!valid)return HGIFail(error,EPERM,@"Publication scratch identity changed");return YES;
}
BOOL HGIApplyIntegrationFiles(HoliGitIntegrationJournal *journal,NSArray<NSDictionary *> *changes,HoliGitIntegrationFilesObserver observer,NSError **error){
  if(!HGIPreflightIntegrationFiles(journal,changes,error))return NO;NSDictionary *progress=HGIProgress(journal,error);if(!progress)return NO;NSMutableDictionary *files=[progress[@"files"] mutableCopy]?:[NSMutableDictionary dictionary];
  NSArray *ordered=[changes sortedArrayUsingComparator:^NSComparisonResult(NSDictionary *a,NSDictionary *b){BOOL ad=a[@"new"]==NSNull.null,bd=b[@"new"]==NSNull.null;if(ad!=bd)return ad?NSOrderedAscending:NSOrderedDescending;return [a[@"path"] compare:b[@"path"]];}];
  for(NSDictionary *c in ordered){NSString *path=c[@"path"];NSMutableDictionary *w=[files[path] mutableCopy]?:[NSMutableDictionary dictionary];if(observer)observer(@"entry-start",path);
    NSString *leaf=nil;int parent=-1;id current=nil;struct stat st;if(!HGIInspect(journal,c,w,&leaf,&parent,&current,&st,error))return NO;
    if(current==NSNull.null&&w[@"oldDirectoryIdentity"]&&c[@"new"]!=NSNull.null){
      struct stat directory;
      if(parent<0||fstatat(parent,leaf.fileSystemRepresentation,&directory,AT_SYMLINK_NOFOLLOW)||!S_ISDIR(directory.st_mode)||!HGIIdentityMatches(directory,w[@"oldDirectoryIdentity"])) {if(parent>=0)close(parent);return HGIFail(error,EBUSY,@"Original directory identity changed");}
      if(!HGIFence(journal,error)||unlinkat(parent,leaf.fileSystemRepresentation,AT_REMOVEDIR)){int e=errno;close(parent);return HGIFail(error,e, e==ENOTEMPTY?@"Untracked contents prevent directory replacement":@"Cannot remove empty original directory");}
      if(fsync(parent)){int e=errno;close(parent);return HGIFail(error,e,@"Directory removal is not durable");}
      close(parent);parent=-1;current=NSNull.null;
    }
    if(current!=NSNull.null&&[current isEqual:c[@"old"]]){
      if(!w[@"oldIdentity"]||!HGIIdentityMatches(st,w[@"oldIdentity"])) {if(parent>=0)close(parent);return HGIFail(error,EBUSY,@"Old entry identity changed");}
      if(!HGIFence(journal,error)||fstatat(parent,leaf.fileSystemRepresentation,&st,AT_SYMLINK_NOFOLLOW)||!HGIIdentityMatches(st,w[@"oldIdentity"])) {close(parent);return HGIFail(error,EPERM,@"Old entry changed before displacement");}
      if(renameatx_np(parent,leaf.fileSystemRepresentation,journal.transactionFD,[c[@"oldSlot"] fileSystemRepresentation],RENAME_EXCL)){int e=errno;close(parent);return HGIFail(error,e,@"Cannot exclusively displace old entry");}
      if(fsync(parent)||fsync(journal.transactionFD)){close(parent);return HGIFail(error,errno,@"Displacement is not durable");}
      struct stat moved;if(fstatat(journal.transactionFD,[c[@"oldSlot"] fileSystemRepresentation],&moved,AT_SYMLINK_NOFOLLOW)||!HGIIdentityMatches(moved,w[@"oldIdentity"])) {close(parent);return HGIFail(error,EPERM,@"Displaced identity mismatch; evidence retained");}
      w[@"displaced"]=@YES;files[path]=w;if(!HGIStore(journal,progress,files,error)){close(parent);return NO;}if(observer)observer(@"old-displaced",path);current=NSNull.null;
    }else if(current!=NSNull.null){NSDictionary *owned=w[@"publishedIdentity"]?:w[@"scratchIdentity"];if(![current isEqual:c[@"new"]]||!owned||!HGIIdentityMatches(st,owned)){if(parent>=0)close(parent);return HGIFail(error,EBUSY,@"Newer destination content retained");}if(!w[@"publishedIdentity"]){w[@"publishedIdentity"]=HGIIdentity(st);files[path]=w;if(!HGIStore(journal,progress,files,error)){close(parent);return NO;}}}
    if(parent>=0)close(parent);
    if(c[@"new"]!=NSNull.null&&![current isEqual:c[@"new"]]){
      NSError *failure=nil;parent=HGIParent(journal.rootFD,path,YES,&leaf,&failure);if(parent<0){if(error)*error=failure;return NO;}struct stat dest;if(fstatat(parent,leaf.fileSystemRepresentation,&dest,AT_SYMLINK_NOFOLLOW)==0){close(parent);return HGIFail(error,EBUSY,@"Destination appeared before publication");}if(errno!=ENOENT){int e=errno;close(parent);return HGIFail(error,e,@"Cannot inspect publication destination");}
      if(!HGIWriteScratch(journal,c,progress,files,error)){close(parent);return NO;}NSString *scratch=[c[@"newArtifact"] stringByAppendingString:@".publish"];if(!HGIFence(journal,error)||fstatat(journal.transactionFD,scratch.fileSystemRepresentation,&dest,AT_SYMLINK_NOFOLLOW)||!HGIIdentityMatches(dest,files[path][@"scratchIdentity"])||dest.st_nlink!=1){close(parent);return HGIFail(error,EPERM,@"Publication scratch changed before consumption");}
      if(renameatx_np(journal.transactionFD,scratch.fileSystemRepresentation,parent,leaf.fileSystemRepresentation,RENAME_EXCL)){int e=errno;close(parent);return HGIFail(error,e,@"Exclusive publication refused");}if(fsync(journal.transactionFD)||fsync(parent)){close(parent);return HGIFail(error,errno,@"Publication is not durable");}
      struct stat published;if(fstatat(parent,leaf.fileSystemRepresentation,&published,AT_SYMLINK_NOFOLLOW)||!HGIIdentityMatches(published,files[path][@"scratchIdentity"])) {close(parent);return HGIFail(error,EPERM,@"Published inode identity mismatch");}
      w=[files[path] mutableCopy];w[@"publishedIdentity"]=HGIIdentity(published);w[@"scratchConsumed"]=@YES;files[path]=w;if(!HGIStore(journal,progress,files,error)){close(parent);return NO;}close(parent);if(observer)observer(@"new-published",path);
    }else if(current==NSNull.null&&c[@"new"]==NSNull.null&&observer)observer(@"entry-deleted",path);
  }
  return HGIFence(journal,error);
}
BOOL HGICleanupIntegrationFiles(HoliGitIntegrationJournal *journal,NSError **error){
  if(!journal||!HGIFence(journal,error))return NO;
  NSDictionary *state=[journal readState:error];if(!state)return NO;
  NSDictionary *progress=[state[@"progress"] isKindOfClass:NSDictionary.class]?state[@"progress"]:@{};
  NSDictionary *files=[progress[@"files"] isKindOfClass:NSDictionary.class]?progress[@"files"]:@{};
  id changes=state[@"plan"][@"changes"];
  if(![changes isKindOfClass:NSArray.class])return HGIFail(error,EINVAL,@"Integration cleanup plan is unavailable");
  NSMutableDictionary *mutableProgress=[progress mutableCopy];
  NSMutableDictionary *cleanup=[progress[@"fileCleanup"] isKindOfClass:NSDictionary.class]?[progress[@"fileCleanup"] mutableCopy]:[NSMutableDictionary dictionary];
  for(NSDictionary *change in changes){
    NSString *path=change[@"path"],*slot=change[@"oldSlot"];
    if(!HGIPath(path)||!HGIName(slot))return HGIFail(error,EINVAL,@"Invalid cleanup plan entry");
    NSDictionary *w=files[path];if(![w[@"displaced"] boolValue])continue;
    id expected=cleanup[path]?:w[@"oldIdentity"];
    if(![expected isKindOfClass:NSDictionary.class])return HGIFail(error,EPERM,@"Displaced entry has no durable identity");
    if(!cleanup[path]){cleanup[path]=expected;mutableProgress[@"fileCleanup"]=[cleanup copy];if(!HGIStore(journal,mutableProgress,files,error))return NO;}
    if(!HGIFence(journal,error))return NO;
    struct stat entry;
    if(fstatat(journal.transactionFD,slot.fileSystemRepresentation,&entry,AT_SYMLINK_NOFOLLOW)==0){
      if(!HGIIdentityMatches(entry,expected)||entry.st_nlink!=1)return HGIFail(error,EPERM,@"Displaced entry was replaced or linked; retained");
      if(!S_ISREG(entry.st_mode)&&!S_ISDIR(entry.st_mode))return HGIFail(error,EPERM,@"Unsafe displaced entry retained");
      if(!HGIFence(journal,error)||unlinkat(journal.transactionFD,slot.fileSystemRepresentation,S_ISDIR(entry.st_mode)?AT_REMOVEDIR:0))return HGIFail(error,errno, @"Displaced entry cleanup incomplete");
      if(fsync(journal.transactionFD))return HGIFail(error,errno,@"Displaced entry cleanup is not durable");
    }else if(errno!=ENOENT)return HGIFail(error,errno,@"Cannot inspect displaced entry cleanup");
    [cleanup removeObjectForKey:path];mutableProgress[@"fileCleanup"]=[cleanup copy];if(!HGIStore(journal,mutableProgress,files,error))return NO;
  }
  // Immutable publication artifacts are exclusively owned by Journal.
  return HGIFence(journal,error);
}
