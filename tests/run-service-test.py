#!/usr/bin/env python3
"""Run the actual service on JVM with deterministic, test-only Android doubles.
This checks application state/lifecycle; it does not emulate Android permissions,
Binder, foreground restrictions, vendor providers or genuine GPS reception.
"""
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent
JSON = Path(os.environ.get('JSON_JAR', str(ROOT.parent / '.android-port-tools/json-20240303.jar')))
SOURCES = {
'android/Manifest.java': '''package android;
public class Manifest { public static class permission { public static final String ACCESS_FINE_LOCATION="fine"; } }''',
'android/content/pm/PackageManager.java': '''package android.content.pm;
public class PackageManager { public static final int PERMISSION_GRANTED=0; }''',
'android/content/pm/ServiceInfo.java': '''package android.content.pm;
public class ServiceInfo { public static final int FOREGROUND_SERVICE_TYPE_LOCATION=8; }''',
'android/content/SharedPreferences.java': '''package android.content;
public class SharedPreferences {
 public static class Disk { public boolean installed; }
 public final Disk disk;
 public boolean installed,failCommitTrue,failCommitFalse;
 public int commits,applies;
 public SharedPreferences(){this(new Disk());}
 public SharedPreferences(Disk disk){this.disk=disk;installed=disk.installed;}
 public boolean getBoolean(String key,boolean fallback){return installed;}
 public Editor edit(){return new Editor();}
 public class Editor {
  private boolean value;
  public Editor putBoolean(String key,boolean value){this.value=value;return this;}
  public boolean commit(){
   commits++; installed=value; // Android may change its cache even when disk writing fails.
   if(value?failCommitTrue:failCommitFalse)return false;
   disk.installed=value;return true;
  }
  public void apply(){applies++;installed=value;} // Deliberately not durable across a process death.
 }
}''',
'android/content/Context.java': '''package android.content;
import android.app.*; import android.location.*; import android.os.*;
public class Context {
 public static final String APP_OPS_SERVICE="ops", LOCATION_SERVICE="loc", NOTIFICATION_SERVICE="notify", POWER_SERVICE="power";
 public static final int MODE_PRIVATE=0;
 public boolean fineGranted=true;
 public final LocationManager testLocations=new LocationManager();
 public final AppOpsManager testOps=new AppOpsManager();
 public final NotificationManager testNotifications=new NotificationManager();
 public final PowerManager testPower=new PowerManager();
 public SharedPreferences testPrefs=new SharedPreferences();
 public Object getSystemService(String name){
  if(LOCATION_SERVICE.equals(name))return testLocations;
  if(APP_OPS_SERVICE.equals(name))return testOps;
  if(NOTIFICATION_SERVICE.equals(name))return testNotifications;
  if(POWER_SERVICE.equals(name))return testPower;
  throw new IllegalArgumentException(name);
 }
 public int checkSelfPermission(String permission){return fineGranted?0:-1;}
 public String getPackageName(){return "dev.dsh.routelab";}
 public SharedPreferences getSharedPreferences(String name,int mode){return testPrefs;}
}''',
'android/content/Intent.java': '''package android.content;
import java.util.*;
public class Intent {
 private String action; private final Map<String,String> values=new HashMap<String,String>();
 public Intent(Context c,Class<?> cls){}
 public Intent setAction(String value){action=value;return this;}
 public String getAction(){return action;}
 public Intent putExtra(String key,String value){values.put(key,value);return this;}
 public String getStringExtra(String key){return values.get(key);}
}''',
'android/app/Service.java': '''package android.app;
import android.content.*; import android.os.*;
public class Service extends Context {
 public static final int START_NOT_STICKY=2, STOP_FOREGROUND_REMOVE=1;
 public boolean stopped,foreground; public Notification foregroundNotification;
 public void onCreate(){} public void onDestroy(){}
 public int onStartCommand(Intent i,int f,int s){return 0;}
 public IBinder onBind(Intent i){return null;}
 public void stopSelf(){stopped=true;}
 public void startForeground(int id,Notification n){foreground=true;foregroundNotification=n;}
 public void startForeground(int id,Notification n,int type){startForeground(id,n);}
 public void stopForeground(int flags){foreground=false;}
}''',
'android/app/AppOpsManager.java': '''package android.app;
public class AppOpsManager {
 public static final int MODE_ALLOWED=0; public static final String OPSTR_MOCK_LOCATION="mock";
 public int result=0;
 public int unsafeCheckOpNoThrow(String op,int uid,String pkg){return result;}
 public int checkOpNoThrow(String op,int uid,String pkg){return result;}
}''',
'android/app/Notification.java': '''package android.app;
import android.content.Context; import java.util.*;
public class Notification {
 public static final String CATEGORY_SERVICE="service";
 public String title,text; public final List<Action> actions=new ArrayList<Action>();
 public static class Builder {
  private final Notification n=new Notification();
  public Builder(Context c,String channel){}
  public Builder setSmallIcon(int id){return this;}
  public Builder setContentTitle(String s){n.title=s;return this;}
  public Builder setContentText(String s){n.text=s;return this;}
  public Builder setContentIntent(PendingIntent p){return this;}
  public Builder setOngoing(boolean b){return this;}
  public Builder setOnlyAlertOnce(boolean b){return this;}
  public Builder setCategory(String c){return this;}
  public Builder addAction(Action a){n.actions.add(a);return this;}
  public Notification build(){return n;}
 }
 public static class Action {
  public String title; public PendingIntent intent;
  public static class Builder {
   private final Action a=new Action();
   public Builder(Object icon,String title,PendingIntent intent){a.title=title;a.intent=intent;}
   public Action build(){return a;}
  }
 }
}''',
'android/app/NotificationChannel.java': '''package android.app;
public class NotificationChannel { public NotificationChannel(String id,String title,int level){} public void setDescription(String s){} public void setShowBadge(boolean b){} }''',
'android/app/NotificationManager.java': '''package android.app;
public class NotificationManager {
 public static final int IMPORTANCE_LOW=2; public Notification last; public int notifyCount;
 public void createNotificationChannel(NotificationChannel c){}
 public void notify(int id,Notification n){last=n;notifyCount++;}
}''',
'android/app/PendingIntent.java': '''package android.app;
import android.content.*;
public class PendingIntent {
 public static final int FLAG_UPDATE_CURRENT=1,FLAG_IMMUTABLE=2;
 public Intent intent;
 public static PendingIntent getActivity(Context c,int n,Intent i,int f){PendingIntent p=new PendingIntent();p.intent=i;return p;}
 public static PendingIntent getService(Context c,int n,Intent i,int f){return getActivity(c,n,i,f);}
}''',
'android/location/Criteria.java': '''package android.location;
public class Criteria { public static final int POWER_LOW=1,ACCURACY_FINE=1; }''',
'android/content/ContentProvider.java': '''package android.content;
import android.database.Cursor; import android.net.Uri;
public abstract class ContentProvider {
 public Context getContext(){return null;}
 public abstract boolean onCreate();
 public abstract Cursor query(Uri uri,String[] projection,String selection,String[] selectionArgs,String sortOrder);
 public abstract String getType(Uri uri);
 public abstract Uri insert(Uri uri,ContentValues values);
 public abstract int delete(Uri uri,String selection,String[] selectionArgs);
 public abstract int update(Uri uri,ContentValues values,String selection,String[] selectionArgs);
}''',
'android/content/ContentValues.java': 'package android.content; public class ContentValues {}',
'android/database/Cursor.java': '''package android.database;
public interface Cursor {
 int getColumnIndexOrThrow(String name);
 double getDouble(int index); long getLong(int index); String getString(int index);
 boolean isNull(int index); int getCount(); boolean moveToNext(); void close();
}''',
'android/database/MatrixCursor.java': '''package android.database;
import java.util.ArrayList; import java.util.List;
public class MatrixCursor implements Cursor {
 private final String[] columns; private final List<Object[]> rows=new ArrayList<Object[]>(); private int position=-1;
 public MatrixCursor(String[] columnNames){this(columnNames,1);}
 public MatrixCursor(String[] columnNames,int capacity){columns=columnNames;}
 public void addRow(Object[] values){rows.add(values);}
 public int getColumnIndexOrThrow(String name){
  for(int i=0;i<columns.length;i++){if(columns[i].equals(name))return i;}
  throw new IllegalArgumentException(name);
 }
 public double getDouble(int index){Object v=current()[index];return v instanceof Number?((Number)v).doubleValue():v instanceof String?Double.parseDouble((String)v):Double.NaN;}
 public long getLong(int index){Object v=current()[index];return v instanceof Number?((Number)v).longValue():v instanceof String?Long.parseLong((String)v):0L;}
 public String getString(int index){Object v=current()[index];return v==null?null:String.valueOf(v);}
 public boolean isNull(int index){return current()[index]==null;}
 public int getCount(){return rows.size();}
 public boolean moveToNext(){return ++position<rows.size();}
 public void close(){}
 private Object[] current(){
  if(position<0||position>=rows.size())throw new IllegalStateException("cursor not on a row");
  return rows.get(position);
 }
}''',
'android/net/Uri.java': '''package android.net;
public class Uri {
 private final String text;
 private Uri(String text){this.text=text;}
 public static Uri parse(String text){return new Uri(text);}
 public String toString(){return text;}
 public boolean equals(Object other){return other instanceof Uri && ((Uri)other).text.equals(text);}
 public int hashCode(){return text.hashCode();}
}''',
'android/location/Location.java': '''package android.location;
public class Location {
 public String provider; public double latitude,longitude,altitude; public float accuracy,speed,bearing,speedAccuracy,bearingAccuracy; public long time,nanos;
 public Location(String provider){this.provider=provider;}
 public void setLatitude(double v){latitude=v;} public void setLongitude(double v){longitude=v;}
 public void setAltitude(double v){altitude=v;} public void setAccuracy(float v){accuracy=v;}
 public void setSpeed(float v){speed=v;} public void setBearing(float v){bearing=v;}
 public void setTime(long v){time=v;} public void setElapsedRealtimeNanos(long v){nanos=v;}
 public void setSpeedAccuracyMetersPerSecond(float v){speedAccuracy=v;}
 public void setBearingAccuracyDegrees(float v){bearingAccuracy=v;}
}''',
'android/location/LocationManager.java': '''package android.location;
import java.util.*;
public class LocationManager {
 public static final String GPS_PROVIDER="gps",NETWORK_PROVIDER="network",FUSED_PROVIDER="fused";
 public boolean enabled=true; public String failAdd="",failOutput="",failRemove=""; public int updates,adds,removes;
 public long addMillis,outputMillis; public Runnable beforeOutput,beforeAdd,afterAdd;
 public final Set<String> providers=new HashSet<String>();
 public final Map<String,Location> fixes=new HashMap<String,Location>();
 public boolean isLocationEnabled(){return enabled;} public boolean isProviderEnabled(String p){return enabled;}
 public void addTestProvider(String name,boolean a,boolean b,boolean c,boolean d,boolean e,boolean f,boolean g,int power,int accuracy){
  if(beforeAdd!=null)beforeAdd.run();
  if(failAdd.equals(name))throw new SecurityException("add failure");
  if(!providers.add(name))throw new IllegalArgumentException("exists"); adds++;
  if(afterAdd!=null)afterAdd.run();
  android.os.SystemClock.now+=addMillis;
 }
 public void setTestProviderEnabled(String name,boolean value){if(!providers.contains(name))throw new IllegalArgumentException(name);}
 public void setTestProviderLocation(String name,Location fix){
  if(beforeOutput!=null)beforeOutput.run();
  if(failOutput.equals(name))throw new SecurityException("output failure");
  if(!providers.contains(name))throw new IllegalArgumentException("missing");
  fixes.put(name,fix);updates++;
  android.os.SystemClock.now+=outputMillis;
 }
 public void removeTestProvider(String name){
  if(failRemove.equals(name))throw new SecurityException("remove failure");
  if(!providers.remove(name))throw new IllegalArgumentException("missing");removes++;
 }
}''',
'android/os/Build.java': '''package android.os;
public class Build { public static class VERSION { public static int SDK_INT=35; } }''',
'android/os/Handler.java': '''package android.os;
import java.util.*;
public class Handler {
 public static final List<Runnable> queue=new ArrayList<Runnable>();
 public Handler(Looper l){} public boolean post(Runnable r){queue.add(r);return true;}
 public static long lastDelay=-1;
 public boolean postDelayed(Runnable r,long ms){queue.add(r);lastDelay=ms;return true;}
 public void removeCallbacks(Runnable r){while(queue.remove(r)){} }
 public static void runNext(){if(queue.isEmpty())throw new AssertionError("no scheduled ticker");queue.remove(0).run();}
}''',
'android/os/Looper.java': '''package android.os;
public class Looper { public static Looper getMainLooper(){return new Looper();} }''',
'android/os/IBinder.java': 'package android.os; public interface IBinder {}',
'android/os/Process.java': 'package android.os; public class Process { public static int myUid(){return 12345;} }',
'android/os/SystemClock.java': '''package android.os;
public class SystemClock { public static long now=10000; public static long elapsedRealtime(){return now;} public static long elapsedRealtimeNanos(){return now*1000000L;} }''',
'android/os/PowerManager.java': '''package android.os;
public class PowerManager {
 public static final int PARTIAL_WAKE_LOCK=1, SCREEN_BRIGHT_WAKE_LOCK=6, ACQUIRE_CAUSES_WAKEUP=0x10000000;
 public WakeLock last, lastScreen; public java.util.List<WakeLock> all=new java.util.ArrayList<WakeLock>();
 public WakeLock newWakeLock(int kind,String tag){
   WakeLock lock=new WakeLock();
   if((kind & SCREEN_BRIGHT_WAKE_LOCK)==SCREEN_BRIGHT_WAKE_LOCK) lastScreen=lock; else last=lock;
   all.add(lock); return lock;
 }
 public static class WakeLock { public boolean held; public void setReferenceCounted(boolean b){} public void acquire(){held=true;} public boolean isHeld(){return held;} public void release(){held=false;} }
}''',
'dev/dsh/routelab/MainActivity.java': 'package dev.dsh.routelab; public class MainActivity {}',
'dev/dsh/routelab/R.java': 'package dev.dsh.routelab; public class R { public static class drawable { public static final int ic_stat_route=1; } }',
}

if not JSON.is_file():
    raise SystemExit('Set JSON_JAR to an org.json JAR')
with tempfile.TemporaryDirectory(prefix='route-lab-service-test-') as directory:
    work = Path(directory)
    files = []
    for name, content in SOURCES.items():
        target = work / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding='utf-8')
        files.append(target)
    app = ROOT / 'app/src/dev/dsh/routelab'
    files.extend(app / name for name in ('RouteEngine.java', 'AppPlan.java', 'PaceProfile.java', 'FixedPosition.java', 'MockLocationService.java', 'RouteStateProvider.java'))
    files.append(ROOT / 'tests/MockLocationServiceTest.java')
    files.append(ROOT / 'tests/RouteStateProviderTest.java')
    subprocess.run(['javac', '-J-Duser.language=en', '-Xlint:-options', '--release', '8', '-encoding', 'UTF-8', '-classpath', str(JSON), '-d', str(work / 'classes'), *map(str, files)], check=True)
    subprocess.run(['java', '-Dfile.encoding=UTF-8', '-cp', str(work / 'classes') + os.pathsep + str(JSON), 'dev.dsh.routelab.MockLocationServiceTest'], check=True)
    subprocess.run(['java', '-Dfile.encoding=UTF-8', '-cp', str(work / 'classes') + os.pathsep + str(JSON), 'dev.dsh.routelab.RouteStateProviderTest'], check=True)
