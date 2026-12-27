using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

// Streams taskbar geometry and no-activation visibility state to Electron.
// All rectangles are native screen pixels; the renderer converts them to DIP.
class Geometry {
 [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
 [StructLayout(LayoutKind.Sequential)] struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }
 [StructLayout(LayoutKind.Sequential)] struct AppBarData {
  public int cbSize; public IntPtr hWnd; public uint uCallbackMessage; public uint uEdge; public Rect rc; public int lParam;
 }

 const uint GA_ROOT=2, GW_HWNDNEXT=2, GW_HWNDPREV=3, DWMWA_CLOAKED=14, DWMWA_EXTENDED_FRAME_BOUNDS=9;
 const uint SWP_NOSIZE=0x0001, SWP_NOMOVE=0x0002, SWP_NOACTIVATE=0x0010;
 const uint SWP_NOOWNERZORDER=0x0200, SWP_NOSENDCHANGING=0x0400, SWP_ASYNCWINDOWPOS=0x4000;
 const uint LWA_ALPHA=0x00000002, ABM_GETSTATE=4, ABS_AUTOHIDE=0x00000001;
 const int GWL_STYLE=-16, GWL_EXSTYLE=-20;
 const int WS_MAXIMIZE=0x01000000, WS_CAPTION=0x00C00000;
 const int WS_EX_TRANSPARENT=0x00000020, WS_EX_LAYERED=0x00080000;
 static readonly IntPtr HWND_TOPMOST=new IntPtr(-1);
 static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2=new IntPtr(-4);

 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindow(string c,string t);
 [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent,IntPtr after,string c,string t);
 [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr h);
 [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h,uint flags);
 [DllImport("user32.dll",CharSet=CharSet.Auto)] static extern bool GetMonitorInfo(IntPtr h,ref MonitorInfo info);
 [DllImport("user32.dll",EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr h,int index);
 [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h,uint flags);
 [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h,out Rect r);
 [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h,uint command);
 [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out uint pid);
 [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr h,out uint crKey,out byte bAlpha,out uint dwFlags);
 [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,uint attribute,out int value,uint size);
 [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h,uint attribute,out Rect value,uint size);
 [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
 [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int width,int height,uint flags);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h,StringBuilder s,int n);
 [DllImport("shell32.dll")] static extern uint SHAppBarMessage(uint msg,ref AppBarData data);

 static void EnableDpiAwareness(){
  try{if(SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))return;}catch{}
  try{SetProcessDPIAware();}catch{}
 }
 static bool IsAutoHideTaskbar(){
  try{
   var data=new AppBarData{cbSize=Marshal.SizeOf(typeof(AppBarData))};
   return (SHAppBarMessage(ABM_GETSTATE,ref data)&ABS_AUTOHIDE)!=0;
  }catch{return false;}
 }
 static string Json(Rect r){
  return "{\"x\":"+r.Left+",\"y\":"+r.Top+",\"width\":"+(r.Right-r.Left)+",\"height\":"+(r.Bottom-r.Top)+"}";
 }
 static bool Overlap(Rect a,Rect b,out Rect overlap){
  overlap=new Rect{
   Left=Math.Max(a.Left,b.Left),Top=Math.Max(a.Top,b.Top),
   Right=Math.Min(a.Right,b.Right),Bottom=Math.Min(a.Bottom,b.Bottom)
  };
  return overlap.Right>overlap.Left&&overlap.Bottom>overlap.Top;
 }
 static bool BelongsTo(IntPtr hit,IntPtr target){
  if(hit==IntPtr.Zero||target==IntPtr.Zero)return false;
  return hit==target||GetAncestor(hit,GA_ROOT)==target;
 }
 static bool IsCloaked(IntPtr h){
  int value;
  try{return DwmGetWindowAttribute(h,DWMWA_CLOAKED,out value,4)==0&&value!=0;}
  catch{return false;}
 }
 static bool IsInvisibleLayered(IntPtr h,int exStyle){
  if((exStyle&WS_EX_LAYERED)==0)return false;
  uint key,flags;byte alpha;
  return GetLayeredWindowAttributes(h,out key,out alpha,out flags)&&(flags&LWA_ALPHA)!=0&&alpha==0;
 }
 static bool FrameBounds(IntPtr h,out Rect r){
  if(DwmGetWindowAttribute(h,DWMWA_EXTENDED_FRAME_BOUNDS,out r,16)==0&&r.Right>r.Left&&r.Bottom>r.Top)return true;
  return GetWindowRect(h,out r);
 }
 static bool CoversMonitor(Rect front,Rect monitor){
  const int tolerance=2;
  return monitor.Right>monitor.Left&&monitor.Bottom>monitor.Top&&
   front.Left<=monitor.Left+tolerance&&front.Top<=monitor.Top+tolerance&&
   front.Right>=monitor.Right-tolerance&&front.Bottom>=monitor.Bottom-tolerance;
 }
 static string RawClassName(IntPtr h){
  if(h==IntPtr.Zero)return "";
  var s=new StringBuilder(256);GetClassName(h,s,s.Capacity);
  return s.ToString();
 }
 static bool IsShellHostProcess(IntPtr h){
  uint pid;
  if(GetWindowThreadProcessId(h,out pid)==0||pid==0)return false;
  try{
   using(var proc=Process.GetProcessById((int)pid)){
    string name=proc.ProcessName;
    return name.Equals("StartMenuExperienceHost",StringComparison.OrdinalIgnoreCase)||
     name.Equals("SearchHost",StringComparison.OrdinalIgnoreCase)||
     name.Equals("ShellExperienceHost",StringComparison.OrdinalIgnoreCase)||
     name.Equals("Widgets",StringComparison.OrdinalIgnoreCase)||
     name.Equals("explorer",StringComparison.OrdinalIgnoreCase);
   }
  }catch{return false;}
 }
 static bool IsShellWindow(IntPtr h,IntPtr taskbar){
  if(BelongsTo(h,taskbar))return true;
  string c=RawClassName(h);
  // Explorer and Windows 11 shell hosts can open monitor-sized windows while the taskbar stays exposed.
  if(c=="XamlExplorerHostIslandWindow"||c=="TopLevelWindowForOverflowXamlIsland"||
     c=="MultitaskingViewFrame"||c=="ForegroundStaging"||
     c=="Shell_InputSwitchTopLevelWindow"||c=="EdgeUiInputTopWndClass"||
     c=="Progman"||c=="WorkerW"||c=="Shell_TrayWnd"||c=="Shell_SecondaryTrayWnd")return true;
  if(c=="Windows.UI.Core.CoreWindow"&&IsShellHostProcess(h))return true;
  return false;
 }
 static bool IsNormalMaximized(IntPtr h){
  int style=GetWindowLong(h,GWL_STYLE);
  return (style&(WS_MAXIMIZE|WS_CAPTION))==(WS_MAXIMIZE|WS_CAPTION);
 }
 static bool CoversTaskbarMonitor(IntPtr taskbar,IntPtr widget,IntPtr candidate,Rect monitor,out Rect bounds){
  bounds=new Rect();
  if(candidate==IntPtr.Zero||candidate==widget)return false;
  if(IsShellWindow(candidate,taskbar))return false;
  if(!IsWindowVisible(candidate)||IsIconic(candidate)||IsCloaked(candidate))return false;
  int exStyle=GetWindowLong(candidate,GWL_EXSTYLE);
  if((exStyle&WS_EX_TRANSPARENT)!=0||IsInvisibleLayered(candidate,exStyle))return false;
  if(!FrameBounds(candidate,out bounds))return false;
  return CoversMonitor(bounds,monitor);
 }
 static bool IsAbove(IntPtr window,IntPtr target){
  IntPtr above=GetWindow(window,GW_HWNDPREV);
  for(int i=0;i<2048&&above!=IntPtr.Zero;i++){
   if(above==target)return true;
   above=GetWindow(above,GW_HWNDPREV);
  }
  return false;
 }
 static bool FullscreenAboveTaskbar(IntPtr taskbar,IntPtr widget,IntPtr foreground,bool autoHide,out Rect front,out IntPtr blocker,out Rect blockerBounds){
  // Active games may use a presentation surface below Explorer's nominal
  // z-order. Keep the foreground check (except standard maximized apps sitting
  // beneath a revealed auto-hide taskbar), then inspect background full-monitor
  // windows above the taskbar so a dialog cannot expose a tile over a game.
  front=new Rect();
  blocker=IntPtr.Zero;
  blockerBounds=new Rect();
  var info=new MonitorInfo();info.Size=Marshal.SizeOf(typeof(MonitorInfo));
  if(taskbar==IntPtr.Zero||!GetMonitorInfo(MonitorFromWindow(taskbar,2),ref info))return false;
  if(CoversTaskbarMonitor(taskbar,widget,foreground,info.Monitor,out front)){
   if(!(autoHide&&IsNormalMaximized(foreground)&&IsAbove(foreground,taskbar))){
    blocker=foreground;
    blockerBounds=front;
    return true;
   }
  }
  IntPtr candidate=GetTopWindow(IntPtr.Zero);
  for(int i=0;i<1024&&candidate!=IntPtr.Zero;i++){
   if(candidate==taskbar)return false;
   Rect candidateBounds;
   if(candidate!=foreground&&candidate!=widget&&CoversTaskbarMonitor(taskbar,widget,candidate,info.Monitor,out candidateBounds)){
    blocker=candidate;
    blockerBounds=candidateBounds;
    return true;
   }
   candidate=GetWindow(candidate,GW_HWNDNEXT);
  }
  return false;
 }
 static IntPtr ResolveTaskbar(IntPtr requested,IntPtr widget,bool secondary){
  if(requested!=IntPtr.Zero&&IsWindow(requested))return requested;
  if(!secondary)return FindWindow("Shell_TrayWnd",null);
  // If a specific secondary taskbar handle was destroyed, only rebind to a bar
  // that actually overlaps this tile rather than jumping to another monitor.
  IntPtr other=IntPtr.Zero;
  Rect widgetRect;
  bool widgetOk=GetWindowRect(widget,out widgetRect);
  for(int i=0;i<16;i++){
   other=FindWindowEx(IntPtr.Zero,other,"Shell_SecondaryTrayWnd",null);
   if(other==IntPtr.Zero)break;
   if(requested==IntPtr.Zero&&!widgetOk)return other;
   Rect candidate;
   if(widgetOk&&GetWindowRect(other,out candidate)){
    Rect overlap;
    if(Overlap(widgetRect,candidate,out overlap))return other;
   }
  }
  return IntPtr.Zero;
 }
 static string ClassName(IntPtr h){
  return RawClassName(h).Replace("\\","\\\\").Replace("\"","\\\"");
 }
 static void WriteUnavailable(StreamWriter output,string secondaryBars){
  output.WriteLine("{\"secondaryBars\":"+secondaryBars+",\"tray\":null,\"fullscreenBlocked\":false,\"taskbarAbove\":false,\"widgetMinimized\":false,\"visible\":false,\"frontClass\":\"\",\"blockerClass\":\"\",\"foregroundHandle\":\"0\",\"bar\":{\"x\":0,\"y\":0,\"width\":0,\"height\":0},\"front\":{\"x\":0,\"y\":0,\"width\":0,\"height\":0},\"blockerBounds\":{\"x\":0,\"y\":0,\"width\":0,\"height\":0}}");
 }

 static void Main(string[] args){
  try{
   int pid;long widgetId;
   if(args.Length<2||!int.TryParse(args[0],out pid)||!long.TryParse(args[1],out widgetId))return;
   IntPtr widget=new IntPtr(widgetId),requested=IntPtr.Zero;
   if(args.Length>2&&!long.TryParse(args[2],out widgetId))return;
   if(args.Length>2)requested=new IntPtr(widgetId);
   var parent=Process.GetProcessById(pid);
   EnableDpiAwareness();
   bool secondary=args.Length>2;
   int raiseCooldown=0,raiseStep=0;
   string lastSecondaryBars="[]";
   IntPtr lastTaskbar=IntPtr.Zero;
   using(var output=new System.IO.StreamWriter(Console.OpenStandardOutput(),new UTF8Encoding(false))){
    output.AutoFlush=true;
    while(!parent.HasExited){
     try{
      IntPtr taskbar=ResolveTaskbar(requested,widget,secondary);
      if(taskbar!=lastTaskbar){lastTaskbar=taskbar;raiseCooldown=0;raiseStep=0;}
      Rect bar=new Rect();bool barOk=taskbar!=IntPtr.Zero&&GetWindowRect(taskbar,out bar);
      bool visible=barOk&&IsWindowVisible(taskbar);
      IntPtr tray=IntPtr.Zero;
      if(taskbar!=IntPtr.Zero){
       tray=FindWindowEx(taskbar,IntPtr.Zero,"TrayNotifyWnd",null);
       if(tray==IntPtr.Zero)tray=FindWindowEx(taskbar,IntPtr.Zero,"ClockButton",null);
      }
      Rect trayRect=new Rect();bool trayOk=tray!=IntPtr.Zero&&GetWindowRect(tray,out trayRect)&&IsWindowVisible(tray);
      Rect widgetRect=new Rect();bool widgetOk=GetWindowRect(widget,out widgetRect);
      bool widgetMinimized=widgetOk&&IsIconic(widget);
      bool widgetVisible=widgetOk&&IsWindowVisible(widget)&&!widgetMinimized;
      IntPtr fg=GetForegroundWindow();
      Rect front,blockerBounds;
      IntPtr blocker;
      bool autoHide=IsAutoHideTaskbar();
      bool fullscreenBlocked=FullscreenAboveTaskbar(taskbar,widget,fg,autoHide,out front,out blocker,out blockerBounds);
      bool taskbarAbove=taskbar!=IntPtr.Zero&&widgetVisible&&IsAbove(widget,taskbar);
      if(!widgetVisible||fullscreenBlocked||!taskbarAbove){
       raiseCooldown=0;
       raiseStep=0;
      }else if(raiseCooldown<=0){
       SetWindowPos(widget,HWND_TOPMOST,0,0,0,0,SWP_NOSIZE|SWP_NOMOVE|SWP_NOACTIVATE|SWP_NOOWNERZORDER|SWP_NOSENDCHANGING|SWP_ASYNCWINDOWPOS);
       raiseStep=Math.Min(raiseStep+1,3);
       raiseCooldown=raiseStep*2;
      }else{
       raiseCooldown--;
      }
      var bars=new StringBuilder("[");
      if(!secondary){
       IntPtr other=IntPtr.Zero;
       for(int i=0;i<16;i++){
        other=FindWindowEx(IntPtr.Zero,other,"Shell_SecondaryTrayWnd",null);
        if(other==IntPtr.Zero)break;
        Rect otherRect;
        if(!IsWindowVisible(other)||!GetWindowRect(other,out otherRect)||otherRect.Right<=otherRect.Left||otherRect.Bottom<=otherRect.Top)continue;
        if(bars.Length>1)bars.Append(",");
        bars.Append("\"").Append(other.ToInt64()).Append("\"");
       }
      }
      bars.Append("]");
      if(!secondary)lastSecondaryBars=bars.ToString();
      output.WriteLine("{\"secondaryBars\":"+bars+",\"tray\":"+(trayOk?Json(trayRect):"null")+",\"fullscreenBlocked\":"+(fullscreenBlocked?"true":"false")+",\"taskbarAbove\":"+(taskbarAbove?"true":"false")+",\"widgetMinimized\":"+(widgetMinimized?"true":"false")+",\"visible\":"+(visible?"true":"false")+",\"frontClass\":\""+ClassName(fg)+"\",\"blockerClass\":\""+ClassName(blocker)+"\",\"foregroundHandle\":\""+fg.ToInt64()+"\",\"bar\":"+Json(bar)+",\"front\":"+Json(front)+",\"blockerBounds\":"+Json(blockerBounds)+"}");
     }catch{
      WriteUnavailable(output,secondary?"[]":lastSecondaryBars);
     }
     Thread.Sleep(500);
    }
   }
  }catch{}
 }
}
