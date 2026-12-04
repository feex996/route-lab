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
 public boolean installed;
 public boolean getBoolean(String key,boolean fallback){return installed;}
 public Editor edit(){return new Editor();}
 public class Editor { public Editor putBoolean(String key,boolean value){installed=value;return this;} public void apply(){} }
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
 public final SharedPreferences testPrefs=new SharedPreferences();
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
 public static final int IMPORTANCE_LOW=2; public Notification last;
 public void createNotificationChannel(NotificationChannel c){}
 public void notify(int id,Notification n){last=n;}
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
 public static final String GPS_PROVIDER="gps",NETWORK_PROVIDER="network";
 public boolean enabled=true; public String failAdd="",failOutput="",failRemove=""; public int updates,adds,removes;
 public long addMillis,outputMillis; public Runnable beforeOutput;
 public final Set<String> providers=new HashSet<String>();
 public final Map<String,Location> fixes=new HashMap<String,Location>();
 public boolean isLocationEnabled(){return enabled;} public boolean isProviderEnabled(String p){return enabled;}
 public void addTestProvider(String name,boolean a,boolean b,boolean c,boolean d,boolean e,boolean f,boolean g,int power,int accuracy){
  if(failAdd.equals(name))throw new SecurityException("add failure");
  if(!providers.add(name))throw new IllegalArgumentException("exists"); adds++;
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
 public boolean postDelayed(Runnable r,long ms){queue.add(r);return true;}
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
 public static final int PARTIAL_WAKE_LOCK=1; public WakeLock last;
 public WakeLock newWakeLock(int kind,String tag){last=new WakeLock();return last;}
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
    files.extend(app / name for name in ('RouteEngine.java', 'AppPlan.java', 'PaceProfile.java', 'FixedPosition.java', 'MockLocationService.java'))
    files.append(ROOT / 'tests/MockLocationServiceTest.java')
    subprocess.run(['javac', '--release', '8', '-encoding', 'UTF-8', '-classpath', str(JSON), '-d', str(work / 'classes'), *map(str, files)], check=True)
    subprocess.run(['java', '-cp', str(work / 'classes') + os.pathsep + str(JSON), 'dev.dsh.routelab.MockLocationServiceTest'], check=True)
