Unicode true
RequestExecutionLevel user
Name "BeamWeft"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\BeamWeft"
Icon "${ICON}"
UninstallIcon "${ICON}"
SetCompressor /FINAL zlib
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "FileFunc.nsh"
!define WEBVIEWKEY "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\BeamWeft"
!define APPDIR "$INSTDIR\versions\${PRODUCT_VERSION}-${BUILD_ID}"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "${APPDIR}\BeamWeft.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "BeamWeft requires Windows 10/11 x64."
    Abort
  ${EndIf}
FunctionEnd

Section
  SetShellVarContext current
  ReadRegStr $0 HKLM "${WEBVIEWKEY}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "${WEBVIEWKEY}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    SetCompress off
    File /oname=MicrosoftEdgeWebView2RuntimeInstallerX64.exe "${WEBVIEW}"
    SetCompress auto
    ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebView2RuntimeInstallerX64.exe" /silent /install' $1
    ${If} $1 != 0
      MessageBox MB_OK|MB_ICONSTOP "WebView2 installation failed ($1)." /SD IDOK
      SetErrorLevel 10
      Abort
    ${EndIf}
  ${EndIf}
  SetOutPath "${APPDIR}"
  File /r "${STAGE}\*"
  FileOpen $0 "${APPDIR}\.beamweft-payload" w
  FileWrite $0 "BeamWeft Windows payload"
  FileClose $0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  Delete "$SMPROGRAMS\BeamWeft.lnk"
  CreateShortCut "$SMPROGRAMS\BeamWeft.lnk" "${APPDIR}\BeamWeft.exe"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayName" "BeamWeft"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKCU "${UNINSTKEY}" "Publisher" "BeamWeft"
  WriteRegStr HKCU "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTKEY}" "DisplayIcon" "${APPDIR}\BeamWeft.exe"
  WriteRegStr HKCU "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "Software\Classes\BeamWeft.Project" "" "BeamWeft Project"
  WriteRegStr HKCU "Software\Classes\BeamWeft.Project\DefaultIcon" "" '"${APPDIR}\BeamWeft.exe",0'
  WriteRegStr HKCU "Software\Classes\BeamWeft.Project\shell\open\command" "" '"${APPDIR}\BeamWeft.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\.beamweft\OpenWithProgids" "BeamWeft.Project" ""
  ReadRegStr $0 HKCU "Software\Classes\.beamweft" ""
  ${If} $0 == ""
    WriteRegStr HKCU "Software\Classes\.beamweft" "" "BeamWeft.Project"
  ${EndIf}
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$SMPROGRAMS\BeamWeft.lnk"
  DeleteRegKey HKCU "${UNINSTKEY}"
  DeleteRegKey HKCU "Software\Classes\BeamWeft.Project"
  DeleteRegValue HKCU "Software\Classes\.beamweft\OpenWithProgids" "BeamWeft.Project"
  DeleteRegKey /ifempty HKCU "Software\Classes\.beamweft\OpenWithProgids"
  ReadRegStr $0 HKCU "Software\Classes\.beamweft" ""
  ${If} $0 == "BeamWeft.Project"
    DeleteRegValue HKCU "Software\Classes\.beamweft" ""
  ${EndIf}
  DeleteRegKey /ifempty HKCU "Software\Classes\.beamweft"
  FindFirst $1 $2 "$INSTDIR\versions\*"
  loop:
    StrCmp $2 "" done
    StrCmp $2 "." next
    StrCmp $2 ".." next
    IfFileExists "$INSTDIR\versions\$2\.beamweft-payload" 0 next
    RMDir /r "$INSTDIR\versions\$2"
    next:
    FindNext $1 $2
    Goto loop
  done:
    FindClose $1
  RMDir "$INSTDIR\versions"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
SectionEnd
