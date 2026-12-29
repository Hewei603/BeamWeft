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

Var Isolated
Function .onInit
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "BeamWeft requires Windows 10/11 x64."
    Abort
  ${EndIf}
  ; A separate acceptance install must not replace an existing user's
  ; shortcuts, file associations or uninstall registration.
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/ISOLATED" $1
  ${IfNot} ${Errors}
    StrCpy $Isolated "isolated"
    ${If} $INSTDIR == "$LOCALAPPDATA\Programs\BeamWeft"
    ${OrIf} ${FileExists} "$INSTDIR\*.*"
      SetErrorLevel 11
      Abort
    ${EndIf}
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
  File /r /x "BeamWeft-MCP.exe" "${STAGE}\*"
  FileOpen $0 "${APPDIR}\.beamweft-payload" w
  FileWrite $0 "BeamWeft Windows payload"
  FileClose $0
  ; The stdio host keeps one stable command path even if a previous session
  ; still has the launcher open. New sessions follow the selected payload.
  SetOutPath "$INSTDIR"
  SetOverwrite try
  File "${STAGE}\BeamWeft-MCP.exe"
  SetOverwrite on
  FileOpen $0 "$INSTDIR\mcp-version.txt" w
  FileWrite $0 "${PRODUCT_VERSION}-${BUILD_ID}"
  FileClose $0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  ${If} $Isolated == "isolated"
    FileOpen $0 "$INSTDIR\.isolated" w
    FileClose $0
    Return
  ${EndIf}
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
  Delete "$INSTDIR\BeamWeft-MCP.exe"
  Delete "$INSTDIR\mcp-version.txt"
  IfFileExists "$INSTDIR\.isolated" cleanup_payload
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
  cleanup_payload:
  Delete "$INSTDIR\.isolated"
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
