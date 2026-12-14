require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

# Module natif STAMINA (Expo Modules API). Autolinké par `use_expo_modules!` grâce à
# expo-module.config.json à la racine du paquet : aucune ligne à ajouter au Podfile.
Pod::Spec.new do |s|
  s.name           = 'StaminaNative'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = 'STAMINA'
  s.homepage       = 'https://getstamina.io'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/BeNiiX/stamina-sdk.git', tag: "v#{s.version}" }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # WebKit : user-agent WebView · AdSupport + ATT : IDFA · AdServices : jeton Apple Search Ads
  s.frameworks = 'WebKit', 'AdSupport', 'AppTrackingTransparency', 'AdServices'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '**/*.{h,m,swift}'
end
