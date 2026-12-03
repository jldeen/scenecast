# Parses the YAML frontmatter of every tracked SKILL.md with a strict parser (libyaml, via Psych), the way
# GitHub Copilot CLI does, so an unquoted colon in a description can't break /skills again.
#   ruby scripts/check-skill-frontmatter.rb [file ...]
require 'psych'

files = ARGV.empty? ? `git ls-files -- '*SKILL.md'`.split("\n") : ARGV
abort 'No SKILL.md files found.' if files.empty?

failed = false
files.each do |file|
  text = File.read(file, encoding: 'UTF-8').sub(/\A\uFEFF/, '')
  match = text.match(/\A---\r?\n(.*?)\r?\n---\r?\n/m)
  problem =
    if match.nil?
      'no frontmatter between --- lines at the top'
    else
      begin
        data = Psych.safe_load(match[1], filename: file)
        if !data.is_a?(Hash)
          'frontmatter is not a mapping'
        elsif !%w[name description].all? { |key| data[key].is_a?(String) && !data[key].strip.empty? }
          'name and description must both be non-empty strings'
        end
      rescue Psych::Exception => e
        e.message
      end
    end
  if problem
    failed = true
    puts "FAIL #{file}: #{problem}"
  else
    puts "ok   #{file}"
  end
end
exit(failed ? 1 : 0)
