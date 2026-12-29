# iPhone setup the Capacitor template doesn't do by itself: Firebase settings file in the app, push and
# Sign in with Apple switched on, the Google sign-in return address, and push hand-off in AppDelegate.
require 'xcodeproj'
APP = File.expand_path('../ios/App', __dir__)
proj = Xcodeproj::Project.open(File.join(APP, 'App.xcodeproj'))
target = proj.targets.find { |t| t.name == 'App' } or abort 'No App target'
group = proj.main_group.find_subpath('App', true)

plist_name = 'GoogleService-Info.plist'
unless group.files.any? { |f| f.path == plist_name }
  ref = group.new_reference(plist_name)
  target.resources_build_phase.add_file_reference(ref, true)
end

ent_path = File.join(APP, 'App', 'App.entitlements')
File.write(ent_path, <<~XML)
  <?xml version="1.0" encoding="UTF-8"?>
  <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
  <plist version="1.0"><dict>
    <key>aps-environment</key><string>production</string>
    <key>com.apple.developer.applesignin</key><array><string>Default</string></array>
  </dict></plist>
XML
group.new_reference('App.entitlements') unless group.files.any? { |f| f.path == 'App.entitlements' }
target.build_configurations.each { |c| c.build_settings['CODE_SIGN_ENTITLEMENTS'] = 'App/App.entitlements' }
proj.save

info = File.join(APP, 'App', 'Info.plist')
gsi = File.join(APP, 'App', plist_name)
rev = `/usr/libexec/PlistBuddy -c "Print :REVERSED_CLIENT_ID" "#{gsi}"`.strip
abort 'REVERSED_CLIENT_ID missing from GoogleService-Info.plist (switch on Google sign-in in Firebase first)' if rev.empty?
system(%(/usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "#{info}" 2>/dev/null))
system(%(/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" -c "Add :CFBundleURLTypes:0 dict" -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string #{rev}" "#{info}")) or abort 'Info.plist URL types'
system(%(/usr/libexec/PlistBuddy -c "Delete :UIBackgroundModes" "#{info}" 2>/dev/null))
system(%(/usr/libexec/PlistBuddy -c "Add :UIBackgroundModes array" -c "Add :UIBackgroundModes:0 string remote-notification" "#{info}")) or abort 'Info.plist background modes'
system(%(/usr/libexec/PlistBuddy -c "Set :ITSAppUsesNonExemptEncryption false" "#{info}" 2>/dev/null)) ||
  system(%(/usr/libexec/PlistBuddy -c "Add :ITSAppUsesNonExemptEncryption bool false" "#{info}"))
system(%(/usr/libexec/PlistBuddy -c "Add :NSCameraUsageDescription string 'Corkboard uses the camera to scan recipes, letters and your fridge.'" "#{info}" 2>/dev/null))
system(%(/usr/libexec/PlistBuddy -c "Add :NSPhotoLibraryUsageDescription string 'Corkboard lets you choose photos to share with your family.'" "#{info}" 2>/dev/null))

ad = File.join(APP, 'App', 'AppDelegate.swift')
src = File.read(ad)
unless src.include?('capacitorDidRegisterForRemoteNotifications')
  src.sub!(/\n\}\s*\z/, <<~SWIFT)

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        NotificationCenter.default.post(name: .capacitorDidRegisterForRemoteNotifications, object: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        NotificationCenter.default.post(name: .capacitorDidFailToRegisterForRemoteNotifications, object: error)
    }
  }
  SWIFT
  File.write(ad, src)
end
puts 'iOS project set up'
