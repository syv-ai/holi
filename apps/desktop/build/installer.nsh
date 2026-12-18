!macro customInit
  ReadRegStr $R1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  !insertmacro GetDParameter $R0
  ${If} $R1 == ""
  ${AndIf} $R0 == ""
    StrCpy $INSTDIR "$LocalAppData\Programs\${PRODUCT_FILENAME}"
  ${EndIf}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $R1 HKCU "Software\Classes\holi\shell\open\command" ""
    StrCpy $R0 $R1 1
    StrCmp $R0 '"' 0 holiUninstallKeepProtocol
    StrLen $R2 $R1
    IntOp $R2 $R2 - 1
    StrCpy $R3 1
    holiUninstallFindProtocolQuote:
      IntCmp $R3 $R2 holiUninstallKeepProtocol holiUninstallReadProtocolQuote holiUninstallKeepProtocol
    holiUninstallReadProtocolQuote:
      StrCpy $R0 $R1 1 $R3
      StrCmp $R0 '"' holiUninstallCompareProtocol
      IntOp $R3 $R3 + 1
      Goto holiUninstallFindProtocolQuote
    holiUninstallCompareProtocol:
      IntOp $R3 $R3 - 1
      StrCpy $R4 $R1 $R3 1
      GetFullPathName $R4 "$R4"
      GetFullPathName $R5 "$INSTDIR\${PRODUCT_FILENAME}.exe"
      StrCmp $R4 $R5 0 holiUninstallKeepProtocol
      DeleteRegKey HKCU "Software\Classes\holi"
    holiUninstallKeepProtocol:
  ${endIf}
!macroend
