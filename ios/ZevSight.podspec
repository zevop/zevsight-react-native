require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'ZevSight'
  s.version        = package['version']
  s.summary        = package['description']
  s.description    = package['description']
  s.license        = package['license']
  s.author         = 'ZevOp'
  s.homepage       = 'https://github.com/zevop/zevsight-react-native'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: 'https://github.com/zevop/zevsight-react-native.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  # Crash recording only: reports are read and sent by the JS side.
  s.dependency 'KSCrash/Recording', '~> 2.6'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = '**/*.{h,m,mm,swift}'
end
