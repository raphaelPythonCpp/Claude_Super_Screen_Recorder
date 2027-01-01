; Installateur Windows (NSIS 3). Appelé par : python3 tools/construire.py --paquets
; Reçoit VERSION, SORTIE (fichier produit), LISTE (fichiers à installer et à retirer) et TAILLE_KO.
; Installation pour l'utilisateur seul, sans droits d'administrateur.
Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "FileFunc.nsh"

!define NOM "Super Screen Recorder"
!define PROGRAMME "${NOM}.exe"
!define CLE "Software\Microsoft\Windows\CurrentVersion\Uninstall\SuperScreenRecorder"
!define CLE_LANGUE "Software\SuperScreenRecorder"

Name "${NOM}"
OutFile "${SORTIE}"
RequestExecutionLevel user
InstallDir "$LOCALAPPDATA\Programs\${NOM}"
InstallDirRegKey HKCU "${CLE}" "InstallLocation"
; Un fichier impossible à écrire arrête l'installation : jamais de version mélangée.
AllowSkipFiles off
SetCompressor /SOLID lzma
SetCompressorDictSize 64
ManifestDPIAware true

!define MUI_ICON "${__FILEDIR__}\icone.ico"
!define MUI_UNICON "${__FILEDIR__}\icone.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\${PROGRAMME}"
; Choix de la langue au début : celle de la dernière fois, sinon celle de Windows, sinon l'anglais (la première).
!define MUI_LANGDLL_ALWAYSSHOW
!define MUI_LANGDLL_REGISTRY_ROOT HKCU
!define MUI_LANGDLL_REGISTRY_KEY "${CLE_LANGUE}"
!define MUI_LANGDLL_REGISTRY_VALUENAME "Installer Language"
!define MUI_LANGDLL_WINDOWTITLE "${NOM}"
!define MUI_LANGDLL_INFO "Langue · Language · 语言"
!define MUI_WELCOMEPAGE_TITLE_3LINES
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "French"
!insertmacro MUI_LANGUAGE "SimpChinese"
!insertmacro MUI_RESERVEFILE_LANGDLL
LangString CODE ${LANG_FRENCH} "fr"
LangString CODE ${LANG_ENGLISH} "en"
LangString CODE ${LANG_SIMPCHINESE} "zh"
LangString FERMEZ ${LANG_FRENCH} "Fermez ${NOM}, puis cliquez sur Réessayer."
LangString FERMEZ ${LANG_ENGLISH} "Close ${NOM}, then click Retry."
LangString FERMEZ ${LANG_SIMPCHINESE} "请关闭 ${NOM}，然后单击“重试”。"
LangString WINDOWS ${LANG_FRENCH} "${NOM} demande Windows 10 (version 2004 ou plus récente) en 64 bits."
LangString WINDOWS ${LANG_ENGLISH} "${NOM} requires 64-bit Windows 10 (version 2004 or later)."
LangString WINDOWS ${LANG_SIMPCHINESE} "${NOM} 需要 64 位 Windows 10（2004 版或更高版本）。"
LangString PLACE ${LANG_FRENCH} "Pas assez de place sur le disque $1 : il faut environ 1 Go libre."
LangString PLACE ${LANG_ENGLISH} "Not enough space on drive $1: about 1 GB of free space is needed."
LangString PLACE ${LANG_SIMPCHINESE} "磁盘 $1 空间不足：需要约 1 GB 可用空间。"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=${LANG_FRENCH} "ProductName" "${NOM}"
VIAddVersionKey /LANG=${LANG_FRENCH} "FileDescription" "Installation de ${NOM}"
VIAddVersionKey /LANG=${LANG_FRENCH} "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_FRENCH} "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_FRENCH} "LegalCopyright" "Electron (MIT) et FFmpeg (GPL v3) inclus"

; Un programme en cours d'exécution ne peut pas être ouvert en écriture : demander de le fermer.
!macro VERIFIER_FERME FICHIER
  ${Do}
    ${IfNot} ${FileExists} "$INSTDIR\${FICHIER}"
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $0 "$INSTDIR\${FICHIER}" a
    ${IfNot} ${Errors}
      FileClose $0
      ${ExitDo}
    ${EndIf}
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(FERMEZ)" /SD IDCANCEL IDRETRY +2
    Abort
  ${Loop}
!macroend

Function .onInit
  !insertmacro MUI_LANGDLL_DISPLAY
  ${IfNot} ${RunningX64}
  ${OrIfNot} ${AtLeastBuild} 19041
    MessageBox MB_ICONSTOP "$(WINDOWS)" /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function un.onInit
  !insertmacro MUI_UNGETLANGUAGE
FunctionEnd

; La place est vérifiée avant de retirer quoi que ce soit : le double de la taille (copie temporaire comprise).
!macro VERIFIER_PLACE DOSSIER
  ${GetRoot} "${DOSSIER}" $1
  ${DriveSpace} "$1\" "/D=F /S=K" $2
  IntOp $3 ${TAILLE_KO} * 2
  ${If} $2 != ""
  ${AndIf} $2 L< $3
    MessageBox MB_ICONSTOP "$(PLACE)" /SD IDOK
    Abort
  ${EndIf}
!macroend

Section
  !insertmacro VERIFIER_FERME "${PROGRAMME}"
  !insertmacro VERIFIER_FERME "resources\ffmpeg.exe"
  !insertmacro VERIFIER_PLACE "$INSTDIR"
  !insertmacro VERIFIER_PLACE "$TEMP"
  ; Mise à jour : retirer d'abord les fichiers de la version en place.
  ${If} ${FileExists} "$INSTDIR\Desinstaller.exe"
    ExecWait '"$INSTDIR\Desinstaller.exe" /S _?=$INSTDIR'
  ${EndIf}
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Desinstaller.exe"
  WriteRegStr HKCU "${CLE}" "DisplayName" "${NOM}"
  WriteRegStr HKCU "${CLE}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${CLE}" "Publisher" "raphaelPythonCpp"
  WriteRegStr HKCU "${CLE}" "DisplayIcon" "$INSTDIR\${PROGRAMME}"
  WriteRegStr HKCU "${CLE}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${CLE}" "UninstallString" '"$INSTDIR\Desinstaller.exe"'
  WriteRegStr HKCU "${CLE}" "QuietUninstallString" '"$INSTDIR\Desinstaller.exe" /S'
  WriteRegDWORD HKCU "${CLE}" "EstimatedSize" ${TAILLE_KO}
  WriteRegDWORD HKCU "${CLE}" "NoModify" 1
  WriteRegDWORD HKCU "${CLE}" "NoRepair" 1
  ; La langue choisie est aussi celle de l'application (fichier lu par main.js). Écrite après la désinstallation de
  ; l'ancienne version, qui efface la clé ; une installation silencieuse ne choisit rien.
  ${IfNot} ${Silent}
    WriteRegStr HKCU "${CLE_LANGUE}" "Installer Language" $LANGUAGE
    CreateDirectory "$APPDATA\${NOM}"
    ClearErrors
    FileOpen $0 "$APPDATA\${NOM}\language" w
    ${IfNot} ${Errors}
      FileWrite $0 "$(CODE)"
      FileClose $0
    ${EndIf}
  ${EndIf}
  !define INSTALLER
  !include "${LISTE}"
  !undef INSTALLER
  SetOutPath "$INSTDIR"
  CreateShortcut "$SMPROGRAMS\${NOM}.lnk" "$INSTDIR\${PROGRAMME}"
  CreateShortcut "$DESKTOP\${NOM}.lnk" "$INSTDIR\${PROGRAMME}"
SectionEnd

; Ne retire que les fichiers installés (jamais un dossier entier) : rien d'autre n'est perdu.
Section "Uninstall"
  !insertmacro VERIFIER_FERME "${PROGRAMME}"
  !insertmacro VERIFIER_FERME "resources\ffmpeg.exe"
  !define RETIRER
  !include "${LISTE}"
  Delete "$INSTDIR\Desinstaller.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${NOM}.lnk"
  Delete "$DESKTOP\${NOM}.lnk"
  DeleteRegKey HKCU "${CLE}"
  DeleteRegKey HKCU "${CLE_LANGUE}"
SectionEnd
