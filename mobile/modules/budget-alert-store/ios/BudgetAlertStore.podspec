Pod::Spec.new do |s|
  s.name           = 'BudgetAlertStore'
  s.version        = '1.0.0'
  s.summary        = 'Backup-excluded budget alert identity and verification files'
  s.description    = 'Backup-excluded budget alert identity and verification files'
  s.license        = 'MIT'
  s.author         = 'SharedMoney'
  s.homepage       = 'https://sharedmoney.app'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.{h,m,swift}'
  s.exclude_files = 'Tests/'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.test_spec 'Tests' do |test_spec|
    test_spec.source_files = 'Tests/**/*.swift'
    test_spec.libraries = 'c++'
  end
end
