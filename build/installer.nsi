Unicode True
Name "Kura"
OutFile "..\release\Kura-Setup-1.0.0.exe"
InstallDir "$LOCALAPPDATA\Programs\Kura"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!include "MUI2.nsh"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_LANGUAGE "English"
Section "Install"
  Delete "$DESKTOP\SkillVault 技能仓.lnk" ; 改名清理旧快捷方式
  SetOutPath "$INSTDIR"
  File /r "..\release\win-unpacked\*.*"
  CreateShortcut "$DESKTOP\Kura.lnk" "$INSTDIR\Kura.exe"
  CreateDirectory "$SMPROGRAMS\Kura"
  CreateShortcut "$SMPROGRAMS\Kura\Kura.lnk" "$INSTDIR\Kura.exe"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Kura" "DisplayName" "Kura"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Kura" "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Kura" "DisplayVersion" "1.0.0"
SectionEnd
Section "Uninstall"
  RMDir /r "$INSTDIR"
  Delete "$DESKTOP\Kura.lnk"
  RMDir /r "$SMPROGRAMS\Kura"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Kura"
SectionEnd
