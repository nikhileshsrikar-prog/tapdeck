; Removes the "tapdeck" command when the app is uninstalled, but not while it is being updated,
; and only if the file is the one Tapdeck made.
!macro removeTapdeckCommand FILE
  nsExec::Exec 'cmd.exe /d /c findstr /c:"Tapdeck launcher" "$LOCALAPPDATA\Microsoft\WindowsApps\${FILE}" >nul && del /q "$LOCALAPPDATA\Microsoft\WindowsApps\${FILE}"'
  Pop $0
!macroend
!macro customUnInstall
  ${ifNot} ${isUpdated}
    !insertmacro removeTapdeckCommand "tapdeck.cmd"
    !insertmacro removeTapdeckCommand "tapdeck"
  ${endIf}
!macroend
